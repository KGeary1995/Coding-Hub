import fs from 'node:fs';
import path from 'node:path';
import { localDay, LOG_DAYS, type DayUsage as DayUsageTotals, type LogDay, type LogUsage, type PriceRate, type UsageRecord } from '../../../shared/hub';
import { forkStart, shortWrites, subagentLogsAsync, usageCost } from './telemetry';
import { billedGemini, CLAUDE_SUBSCRIPTION_PROVIDER } from '../../../shared/model-prices';
import { geminiUsageFiles, readGeminiRequests } from './gemini-usage';
import { hermesDatabase, hermesStamp, readHermesUsage } from './hermes-usage';
import { COMPRESSED, isCompressed, plainName, readRollout } from './rollouts';

type Json = Record<string, any>;
type Engine = 'claude' | 'codex';
/** Gemini CLI's usage is read from its conversation files (gemini-usage.ts), Hermes Agent's from its state.db (hermes-usage.ts), not from a log like the other two. */
type AnyEngine = Engine | 'gemini' | 'hermes';
/** Hermes' usage rows (running totals) seen at most this many: a session resumed after the window counts only what it gains. */
const HERMES_ROWS = 20000;
/** What one conversation file has added so far: its rows before the last are settled; the last one may still be growing, so it is read again and its earlier share (`tail`) taken off first. */
interface GeminiFile { settled: number; mtime: number; tail: { day: string; model: string; tokens: Tokens } | null }
/** Gemini CLI's files are looked at this often at most: each look opens the changed ones. */
const GEMINI_EVERY = 15000;
interface Tokens { input: number; output: number; cached: number; cacheWrite: number; /** Of `cacheWrite`, for 5 minutes (Claude; absent: none). */ cacheWrite5m?: number }
/**
 * Where a log was read to; for Codex, the session's running total so far and its model. A compressed rollout is read whole
 * (`offset` is then in its decompressed lines, as for the `.jsonl` it was), and `packed` is its size when read: it is
 * read again only when that changes.
 */
interface FileState { engine: Engine; offset: number; partial: Buffer; model: string; total: Tokens; packed?: number;
  /** A forked thread (session_meta `forked_from_id`) whose first token report has not been read: it starts from the thread's total (forkStart). */
  fork?: true;
  /** A Codex rollout's last change when listed: its progress is kept while that is inside the window, wherever its date folder is. */
  mtime?: number }
export interface UsageSource { engine: Engine; root: string }
/**
 * A suggested reply Trace asked a small model for (chat/suggest.ts), counted by its own id: no log Trace reads holds it
 * (Codex runs it --ephemeral; agy's conversation is deleted once read). `conversation`: agy's, whose file is then not
 * counted as well; `inLogs`: it was counted from that file before this came, so this is not counted.
 */
interface Suggested { day: string; engine: 'codex' | 'gemini'; model: string; tokens: Tokens; conversation?: string; inLogs?: true }
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const zero = (): Tokens => ({ input: 0, output: 0, cached: 0, cacheWrite: 0 });
/** Each read takes at most this much of a log, so parsing it never holds the main process for long; the next piece follows after the I/O. */
const READ_CHUNK = 1024 * 1024;
const VISITED = 50000;
/** Codex appends a resumed session to its first rollout, in its old date folder: folders older than the window are looked through this often at most (and at a start). */
const OLDER_EVERY = 60000;
/** A read that finished this recently answers the window's quick follow-up questions instead of starting another. */
const FRESH = 2000;
/** What was read is saved at most this often while logs grow, and when a catch-up finishes. */
const SAVE_EVERY = 60000;
const SAVED_VERSION = 1;
/** Only lines holding one of these are parsed: most of a transcript is prompts and tool output. */
const WANTED: Record<Engine, Buffer[]> = { claude: [Buffer.from('"usage"')], codex: [Buffer.from('"session_meta"'), Buffer.from('"turn_context"'), Buffer.from('"token_count"')] };
const tokens = (value: unknown): Tokens => { if (!Array.isArray(value) || (value.length !== 4 && value.length !== 5) || !value.every((n) => count(n) === n)) throw new Error('Not tokens.'); return { input: value[0], output: value[1], cached: value[2], cacheWrite: value[3], ...(value[4] ? { cacheWrite5m: value[4] } : {}) }; };
const list = (used: Tokens) => [used.input, used.output, used.cached, used.cacheWrite, ...(used.cacheWrite5m ? [used.cacheWrite5m] : [])];
/** The day of a Codex rollout's date folder (`sessions/YYYY/MM/DD/`). */
const folderDay = (file: string) => { const match = /(\d{4})[\\/](\d{2})[\\/](\d{2})[\\/][^\\/]+$/.exec(file); return match ? `${match[1]}-${match[2]}-${match[3]}` : null; };

/**
 * This computer's usage by local day from the CLIs' own logs (Claude Code's transcripts and Codex's rollouts), for the
 * last LOG_DAYS days, whether or not Trace ran them or was open at the time. A Claude reply counts once by its message
 * id, on the day it was written; a Codex session counts what its running total gained on each day.
 *
 * Logs are read in the background (`refresh`, asynchronous, a piece at a time) where the last read stopped, and where it
 * stopped is saved with the totals (`file`), so a start reads only what the logs gained since: 60 days of logs can be
 * over a gigabyte. `days` and `totals` answer at once from what has been read, and start a read when the last is old.
 */
export class DayUsage {
  private files = new Map<string, FileState>();
  /**
   * Claude message ids counted so far, with their day (ids older than the window go), model and what was counted: a later
   * copy of a reply with more (Claude Code writes a reply again as it grows) adds what it has more, as a run's count keeps
   * the largest. `tokens` is null for an id saved before they were kept: its count stays as it was.
   */
  private seen = new Map<string, { day: string; model: string; tokens: Tokens | null }>();
  /** Tokens by day, engine and model. */
  private used = new Map<string, Map<string, Tokens>>();
  private complete = false; private reading: Promise<void> | null = null; private readAt = 0; private loaded = false; private dirty = false; private savedAt = 0; private saving: Promise<void> | null = null;
  private gemini = new Map<string, GeminiFile>(); private geminiReadAt = 0;
  /** When each Codex root's date folders older than the window were last looked through (OLDER_EVERY). */
  private olderAt = new Map<string, number>();
  /** Each Hermes usage row's running total as last counted (hermes-usage.ts), and when its database was last read. */
  private hermes = new Map<string, Tokens>(); private hermesReadAt = 0; private hermesStamps = new Map<string, number>();
  /**
   * What a provider billed for Hermes' rows (`actual_cost_usd`): each row's running total as last counted, and the dollars
   * by day and model (`#actual`, hermes-usage.ts billedModel), which price those tokens instead of a published rate.
   */
  private hermesActual = new Map<string, number>(); private hermesPaid = new Map<string, number>();
  /** Suggested replies' tokens by id, kept in a file of their own (`suggestion-usage.json` beside `file`): the logs never hold them, so reading those again must not lose them. */
  private suggested = new Map<string, Suggested>(); private suggestedLoaded = false;
  /** `geminiHome`: Gemini CLI's data folder (null: none, as in most tests). `hermesHome`: Hermes Agent's, read only while its agent is turned on here. */
  constructor(private sources: () => UsageSource[], private rates: () => PriceRate[], private now = () => new Date(), private file: string | null = null, private geminiHome: () => string | null = () => null, private hermesHome: () => string | null = () => null, private namedHomes: (provider: 'gemini' | 'hermes') => { id: string; home: string }[] = () => []) {}
  /** Every day's totals from what has been read; `complete` is false while a read is still going (see `settled`). */
  days(): LogUsage {
    if (!this.reading && Date.now() - this.readAt >= FRESH) void this.refresh();
    const oldest = localDay(this.first(this.now()));
    let rates: PriceRate[] = []; try { rates = this.rates(); } catch { /* Unpriced. */ }
    const days: LogUsage['days'] = {};
    const rows: [string, AnyEngine, string, Tokens][] = [];
    for (const [key, models] of this.used) { const [day, engine] = key.split('\n') as [string, AnyEngine]; for (const [model, used] of models) rows.push([day, engine, model, used]); }
    for (const item of this.suggested.values()) if (!item.inLogs) rows.push([item.day, item.engine, item.model, item.tokens]);
    for (const [day, engine, model, used] of rows) {
      if (day < oldest) continue;
      const entry = (days[day] ??= {}); const total: LogDay = entry[engine] ??= { input: 0, output: 0, cached: 0, cacheWrite: 0, cost: null };
      // `input` is input outside the cache: Codex counts cached input inside its input, Claude reports it separately.
      total.input += engine === 'codex' ? Math.max(0, used.input - used.cached) : used.input; total.output += used.output; total.cached += used.cached; total.cacheWrite += used.cacheWrite;
      // Hermes' rows a provider billed cost what it billed (docs/hermes.md, Cost); unknown when that was not kept.
      const cost = engine === 'hermes' && model.endsWith('#actual') ? this.hermesPaid.get(`${day}\n${model}`) ?? null : usageCost({ engine, model, ...used } as UsageRecord, rates, day); if (cost !== null) total.cost = (total.cost ?? 0) + cost;
      // Hermes' turns on the Claude subscription: $0 here, and Usage says they draw on the Claude plan's limits.
      if (engine === 'hermes' && CLAUDE_SUBSCRIPTION_PROVIDER.test(model)) total.claudePlan = (total.claudePlan ?? 0) + used.input + used.cacheWrite + used.output;
    }
    return { days, complete: this.complete && !this.reading };
  }
  /** Today's totals, for the status bar. */
  totals(): DayUsageTotals {
    const { days, complete } = this.days(); const day = localDay(this.now()); const today = days[day] ?? {};
    const cost = [today.claude?.cost, today.codex?.cost, today.gemini?.cost, today.hermes?.cost].reduce<number | null>((sum, value) => value === null || value === undefined ? sum : (sum ?? 0) + value, null);
    return { day, claude: today.claude ? today.claude.input + today.claude.cacheWrite + today.claude.output : 0, codex: today.codex ? today.codex.input + today.codex.output : 0, ...(today.gemini ? { gemini: today.gemini.input + today.gemini.cacheWrite + today.gemini.output } : {}), ...(today.hermes ? { hermes: today.hermes.input + today.hermes.cacheWrite + today.hermes.output } : {}), cost, complete };
  }
  /**
   * A suggested reply's tokens (input as its CLI reports it: Codex's with cached input inside, agy's outside), on today,
   * once by `id`. A Gemini one whose conversation the totals already read from agy's file is left to that file.
   */
  addSuggestion(id: string, engine: 'codex' | 'gemini', usage: { model: string; input: number; output: number; cached: number }, conversation: string | null = null) {
    this.loadSuggested(); if (this.suggested.has(id)) return;
    const name = conversation?.toLowerCase(); const read = Boolean(name && [...this.gemini.keys()].some((file) => path.basename(file).toLowerCase() === `${name}.db`));
    this.suggested.set(id.slice(0, 100), { day: localDay(this.now()), engine, model: usage.model, tokens: { output: count(usage.output), cached: count(usage.cached), ...billedGemini({ model: usage.model, input: count(usage.input), cached: count(usage.cached) }, this.now()) }, ...(name ? { conversation: name } : {}), ...(read ? { inLogs: true as const } : {}) });
    this.dirty = true; this.suggestedDirty = true;
  }
  private suggestedDirty = false;
  private suggestedFile() { return this.file ? path.join(path.dirname(this.file), 'suggestion-usage.json') : null; }
  /** The suggested replies an earlier start kept; an unreadable file loses only them, never the logs' totals. */
  private loadSuggested() {
    if (this.suggestedLoaded) return; this.suggestedLoaded = true; const file = this.suggestedFile(); if (!file) return;
    let saved: Json; try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
    try {
      for (const [id, item] of Object.entries((saved?.suggested ?? {}) as Record<string, Json>)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(item.day) || (item.engine !== 'codex' && item.engine !== 'gemini') || typeof item.model !== 'string') continue;
        this.suggested.set(id, { day: item.day, engine: item.engine, model: item.model, tokens: tokens(item.tokens), ...(typeof item.conversation === 'string' ? { conversation: item.conversation } : {}), ...(item.inLogs === true ? { inLogs: true as const } : {}) });
      }
    } catch { /* Kept as far as it was read. */ }
  }
  /** Reads what the logs gained since the last read; calls while one runs share it. Never rejects. */
  refresh(): Promise<void> {
    this.reading ??= this.scan().catch(() => { /* Unreadable logs leave the totals as they were; the next read tries again. */ }).finally(() => { this.reading = null; this.readAt = Date.now(); });
    return this.reading;
  }
  /**
   * Waits for a read of what the logs gained, at most `wait` ms, so a caller that asks once (the phone, the budget alerts)
   * gets current numbers and `complete` from `days`/`totals` right after; a start's long catch-up is not waited for.
   */
  async settled(wait = 2000): Promise<void> {
    const reading = this.reading ?? (Date.now() - this.readAt >= FRESH ? this.refresh() : null); if (!reading) return;
    let timer: ReturnType<typeof setTimeout> | undefined; await Promise.race([reading, new Promise<void>((resolve) => { timer = setTimeout(resolve, wait); })]); clearTimeout(timer);
  }
  /** Saves where each log was read to and the totals (written to a temporary file, then renamed), if anything changed. */
  save(): Promise<void> {
    if (!this.file || !this.dirty) return this.saving ?? Promise.resolve();
    const files: Record<string, { engine: Engine; offset: number; model: string; total: number[]; packed?: number; fork?: true; mtime?: number }> = {};
    // A line not yet complete is read again from its start next time.
    for (const [file, state] of this.files) files[file] = { engine: state.engine, offset: state.offset - state.partial.length, model: state.model, total: list(state.total), ...(state.packed !== undefined ? { packed: state.packed } : {}), ...(state.fork ? { fork: true as const } : {}), ...(state.mtime !== undefined ? { mtime: state.mtime } : {}) };
    // Hermes' days are kept apart (`hermesUsed`): an older Trace reading this file refuses an engine it does not know in `used`, and would read every log again.
    const used: Record<string, Record<string, number[]>> = {}; const hermesUsed: typeof used = {}; for (const [key, models] of this.used) (key.endsWith('\nhermes') ? hermesUsed : used)[key] = Object.fromEntries([...models].map(([model, value]) => [model, list(value)]));
    const seen: Record<string, (string | (string | number)[])[]> = {}; for (const [id, item] of this.seen) (seen[item.day] ??= []).push(item.tokens ? [id, item.model, ...list(item.tokens)] : id);
    // One name (saves run one at a time, and one Trace runs at a time), so a save cut short is overwritten by the next.
    const text = JSON.stringify({ version: SAVED_VERSION, files, used, seen, gemini: Object.fromEntries([...this.gemini].map(([file, state]) => [file, { settled: state.settled, mtime: state.mtime, tail: state.tail ? { day: state.tail.day, model: state.tail.model, tokens: list(state.tail.tokens) } : null }])), hermesUsed, hermes: Object.fromEntries([...this.hermes].map(([key, value]) => [key, list(value)])), hermesActual: Object.fromEntries(this.hermesActual), hermesPaid: Object.fromEntries(this.hermesPaid) }); const target = this.file; const temporary = `${target}.tmp`;
    const extra = this.suggestedDirty ? { file: this.suggestedFile()!, text: JSON.stringify({ version: 1, suggested: Object.fromEntries([...this.suggested].map(([id, item]) => [id, { ...item, tokens: list(item.tokens) }])) }) } : null;
    this.dirty = false; this.suggestedDirty = false; this.savedAt = Date.now();
    const replace = async (file: string, content: string) => { await fs.promises.writeFile(`${file}.tmp`, content, { mode: 0o600 }); await fs.promises.rename(`${file}.tmp`, file); };
    const write = async () => { await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 }); if (extra) await replace(extra.file, extra.text); await replace(target, text); };
    const next: Promise<void> = (this.saving ?? Promise.resolve()).then(write).catch(async () => { this.dirty = true; if (extra) this.suggestedDirty = true; /* Saved again after the next read. */ await fs.promises.unlink(temporary).catch(() => {}); if (extra) await fs.promises.unlink(`${extra.file}.tmp`).catch(() => {}); }).finally(() => { if (this.saving === next) this.saving = null; });
    this.saving = next; return next;
  }
  private first(now: Date) { return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (LOG_DAYS - 1)); }
  private async scan() {
    if (!this.loaded) { this.loaded = true; await this.load(); this.loadSuggested(); }
    const now = this.now(); const first = this.first(now); const oldest = localDay(first); const found = new Set<string>(); let cut = false;
    for (const source of this.sources()) { const candidates = await this.candidates(source, first.getTime(), now); cut ||= candidates.cut; for (const { file, size, mtime } of candidates.files) { found.add(plainName(file)); await this.read(source.engine, file, size, mtime, oldest); } }
    await this.readGemini(first.getTime(), oldest);
    await this.readHermes(first.getTime(), oldest);
    // Logs that left the window, and replies and days older than it, are not needed again. A Codex rollout keeps its
    // running total until its last change leaves the window (its date folder, when that was not saved): one listing
    // without it (moved away and back, a failed stat) must not read it again from its start with a zero total and count
    // its days in the window twice. Claude replies count once by id.
    for (const [file, state] of this.files) {
      const day = state.engine === 'codex' && state.mtime === undefined ? folderDay(file) : null;
      if (state.engine === 'codex' && state.mtime !== undefined ? state.mtime < first.getTime() : day ? day < oldest : !cut && !found.has(file)) { this.files.delete(file); this.dirty = true; }
    }
    for (const [id, item] of this.seen) if (item.day < oldest) { this.seen.delete(id); this.dirty = true; }
    for (const key of this.used.keys()) if (key.split('\n')[0] < oldest) { this.used.delete(key); this.dirty = true; }
    for (const key of this.hermesPaid.keys()) if (key.split('\n')[0] < oldest) { this.hermesPaid.delete(key); this.dirty = true; }
    for (const [id, item] of this.suggested) if (item.day < oldest) { this.suggested.delete(id); this.dirty = true; this.suggestedDirty = true; }
    const caughtUp = !this.complete; this.complete = true;
    if (this.dirty && (caughtUp || Date.now() - this.savedAt >= SAVE_EVERY)) await this.save();
  }
  /** What an earlier start saved; a missing, unreadable or older-format file means the logs are read again. */
  private async load() {
    if (!this.file) return;
    let saved: Json; try { saved = JSON.parse(await fs.promises.readFile(this.file, 'utf8')); } catch { return; }
    try {
      if (saved?.version !== SAVED_VERSION) return;
      for (const [file, state] of Object.entries(saved.files as Record<string, Json>)) { if (count(state.offset) !== state.offset || typeof state.model !== 'string' || (state.engine !== 'claude' && state.engine !== 'codex')) throw new Error('Not a log.'); this.files.set(file, { engine: state.engine, offset: state.offset, partial: Buffer.alloc(0), model: state.model, total: tokens(state.total), ...(count(state.packed) === state.packed ? { packed: state.packed } : {}), ...(state.fork === true ? { fork: true as const } : {}), ...(typeof state.mtime === 'number' && Number.isFinite(state.mtime) ? { mtime: state.mtime } : {}) }); }
      for (const [key, models] of Object.entries(saved.used as Record<string, Record<string, unknown>>)) { if (!/^\d{4}-\d{2}-\d{2}\n(claude|codex|gemini)$/.test(key)) throw new Error('Not a day.'); this.used.set(key, new Map(Object.entries(models).map(([model, value]) => [model, tokens(value)]))); }
      // Absent in a file saved before Hermes' usage was read: its rows are then read from their start.
      for (const [key, models] of Object.entries((saved.hermesUsed ?? {}) as Record<string, Record<string, unknown>>)) { if (!/^\d{4}-\d{2}-\d{2}\nhermes$/.test(key)) throw new Error('Not a day.'); this.used.set(key, new Map(Object.entries(models).map(([model, value]) => [model, tokens(value)]))); }
      for (const [key, value] of Object.entries((saved.hermes ?? {}) as Record<string, unknown>)) this.hermes.set(key, tokens(value));
      // Absent before billed dollars were kept: nothing was counted as billed then.
      const dollars = (value: unknown) => { if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Not dollars.'); return value; };
      for (const [key, value] of Object.entries((saved.hermesActual ?? {}) as Record<string, unknown>)) this.hermesActual.set(key, dollars(value));
      for (const [key, value] of Object.entries((saved.hermesPaid ?? {}) as Record<string, unknown>)) this.hermesPaid.set(key, dollars(value));
      for (const [day, ids] of Object.entries(saved.seen as Record<string, unknown>)) { if (!Array.isArray(ids)) throw new Error('Not ids.'); for (const id of ids) { if (typeof id === 'string') this.seen.set(id, { day, model: '', tokens: null }); else if (Array.isArray(id) && typeof id[0] === 'string' && typeof id[1] === 'string') this.seen.set(id[0], { day, model: id[1], tokens: tokens(id.slice(2)) }); } }
      // Absent in a file saved before Gemini CLI's usage was read: its conversations are then read from their start.
      for (const [file, state] of Object.entries((saved.gemini ?? {}) as Record<string, Json>)) { if (count(state.settled) !== state.settled || typeof state.mtime !== 'number') throw new Error('Not a conversation.'); this.gemini.set(file, { settled: state.settled, mtime: state.mtime, tail: state.tail ? { day: String(state.tail.day), model: String(state.tail.model), tokens: tokens(state.tail.tokens) } : null }); }
    } catch { this.files.clear(); this.used.clear(); this.seen.clear(); this.gemini.clear(); this.hermes.clear(); this.hermesActual.clear(); this.hermesPaid.clear(); }
  }
  /**
   * Gemini CLI's requests since the last look, from the conversation files that changed (terminal channels and Round
   * Table seats alike). A request counts on the day of the step it followed (the file's last change when it has none).
   * One conversation is read between two turns of the event loop: its request records are a few megabytes at most.
   */
  private async readGemini(since: number, oldest: string) {
    const home = this.geminiHome(); if (!home || Date.now() - this.geminiReadAt < GEMINI_EVERY) return; this.geminiReadAt = Date.now();
    const present = new Set<string>();
    // A suggested reply's conversation is counted from Trace's own record of it (addSuggestion), unless read here first.
    const suggestions = new Set([...this.suggested.values()].flatMap((item) => item.conversation && !item.inLogs ? [`${item.conversation}.db`] : []));
    for (const folder of [home, ...this.namedHomes('gemini').map((profile) => profile.home)]) for (const { file, mtime } of geminiUsageFiles(folder, since)) {
      if (suggestions.has(path.basename(file).toLowerCase()) && !this.gemini.has(file)) continue;
      present.add(file); const state = this.gemini.get(file) ?? { settled: 0, mtime: 0, tail: null }; if (state.mtime === mtime) continue;
      await new Promise((resolve) => setImmediate(resolve));
      const read = readGeminiRequests(file, state.settled); if (!read) continue;
      const negative = (used: Tokens): Tokens => ({ input: -used.input, output: -used.output, cached: -used.cached, cacheWrite: -used.cacheWrite });
      if (state.tail) this.add(state.tail.day, 'gemini', state.tail.model, negative(state.tail.tokens));
      // Fewer rows than were counted: another file under the same name. What it holds now is not added to what the old one gave.
      if (read.rows < state.settled) { this.gemini.set(file, { settled: read.rows, mtime, tail: null }); this.dirty = true; continue; }
      let tail: GeminiFile['tail'] = null;
      for (const request of read.requests) {
        const day = localDay(new Date((request.at ?? mtime / 1000) * 1000)); if (day < oldest) continue;
        const used = { input: request.input, output: request.output, cached: request.cached, cacheWrite: request.cacheWrite }; this.add(day, 'gemini', request.model, used);
        if (request.row === read.rows - 1) tail = { day, model: request.model, tokens: used };
      }
      this.gemini.set(file, { settled: Math.max(0, read.rows - 1), mtime, tail }); this.dirty = true;
    }
    for (const file of this.gemini.keys()) if (!present.has(file)) { this.gemini.delete(file); this.dirty = true; }
  }
  /**
   * Hermes Agent's usage since the last look (hermes-usage.ts), when its database changed: each row is a running total, and
   * what it gained since it was last counted counts on the day of its `last_seen`, as a Codex rollout's total counts its
   * gain. Its terminal, its chats in Trace and its sessions outside Trace alike; a row first seen counts whole.
   */
  private async readHermes(since: number, oldest: string) {
    const home = this.hermesHome(); if (!home || Date.now() - this.hermesReadAt < GEMINI_EVERY) return; this.hermesReadAt = Date.now();
    for (const profile of [{ id: '', home }, ...this.namedHomes('hermes')]) await this.readHermesAccount(profile.home, profile.id, since, oldest);
  }
  private async readHermesAccount(home: string, id: string, since: number, oldest: string) {
    const file = hermesDatabase(home); const stamp = hermesStamp(file); if (stamp === null || stamp === this.hermesStamps.get(file)) return;
    await new Promise((resolve) => setImmediate(resolve));
    const rows = readHermesUsage(file, Math.floor(since / 1000)); if (!rows) return; this.hermesStamps.set(file, stamp);
    for (const row of rows) {
      const rowKey = id ? id + ':' + row.key : row.key;
      const day = localDay(new Date((row.at || Date.now() / 1000) * 1000));
      // Billed dollars count what they gained, as tokens do (an actual cost alone is no usage to Hermes, so it may come apart).
      const billed = row.actual - (this.hermesActual.get(rowKey) ?? 0);
      if (billed > 0) { this.hermesActual.set(rowKey, row.actual); this.dirty = true; if (day >= oldest && row.model.endsWith('#actual')) { const key = `${day}\n${row.model}`; this.hermesPaid.set(key, (this.hermesPaid.get(key) ?? 0) + billed); } }
      const before = this.hermes.get(rowKey) ?? zero(); const now = { input: row.input, output: row.output, cached: row.cached, cacheWrite: row.cacheWrite };
      const gained = { input: Math.max(0, now.input - before.input), output: Math.max(0, now.output - before.output), cached: Math.max(0, now.cached - before.cached), cacheWrite: Math.max(0, now.cacheWrite - before.cacheWrite) };
      if (!gained.input && !gained.output && !gained.cached && !gained.cacheWrite) continue;
      // Never lower: a row Hermes wrote again smaller does not count its earlier tokens twice.
      this.hermes.delete(rowKey); this.hermes.set(rowKey, { input: Math.max(now.input, before.input), output: Math.max(now.output, before.output), cached: Math.max(now.cached, before.cached), cacheWrite: Math.max(now.cacheWrite, before.cacheWrite) }); this.dirty = true;
      if (day >= oldest) this.add(day, 'hermes', row.model, gained);
    }
    // The rows seen longest ago go first (a Map keeps the order rows were last counted in).
    for (const key of this.hermes.keys()) { if (this.hermes.size <= HERMES_ROWS) break; this.hermes.delete(key); this.hermesActual.delete(key); }
  }
  private add(day: string, engine: AnyEngine, model: string, tokens: Tokens) {
    const key = `${day}\n${engine}`; let models = this.used.get(key); if (!models) { models = new Map(); this.used.set(key, models); }
    const used = models.get(model) ?? zero(); for (const name of ['input', 'output', 'cached', 'cacheWrite'] as const) used[name] += tokens[name]; if (tokens.cacheWrite5m) used.cacheWrite5m = (used.cacheWrite5m ?? 0) + tokens.cacheWrite5m; models.set(model, used);
  }
  /**
   * Logs changed since `since`: Claude's conversations (`projects/<project>/<id>.jsonl`) and, for those, their
   * subagents' (see subagentLogs); Codex's rollouts, compressed (`.jsonl.zst`) or not, in the date folders of the same
   * days, and in older ones: those whose progress is kept, every time, and all of them every OLDER_EVERY. `cut`: the
   * listing was cut short.
   */
  private async candidates(source: UsageSource, since: number, now: Date): Promise<{ files: { file: string; size: number; mtime: number }[]; cut: boolean }> {
    const found: { file: string; size: number; mtime: number }[] = []; let visited = 0; let cut = false;
    const changed = async (file: string) => { try { const stat = await fs.promises.stat(file); return stat.isFile() && stat.mtimeMs >= since ? { file, size: stat.size, mtime: stat.mtimeMs } : null; } catch { return null; } };
    const logs = async (folder: string) => {
      let names: string[]; try { names = await fs.promises.readdir(folder); } catch { return []; }
      const files: { file: string; size: number; mtime: number }[] = [];
      for (const name of names) { if (++visited > VISITED) { cut = true; break; } const log = name.endsWith('.jsonl') || (source.engine === 'codex' && name.endsWith('.jsonl.zst')) ? await changed(path.join(folder, name)) : null; if (log) files.push(log); }
      return files;
    };
    if (source.engine === 'claude') {
      const projects = path.join(source.root, 'projects'); let folders: string[] = []; try { folders = await fs.promises.readdir(projects); } catch { /* No conversations yet. */ }
      for (const project of folders) for (const conversation of await logs(path.join(projects, project))) { found.push(conversation); for (const { file } of await subagentLogsAsync(path.join(conversation.file.slice(0, -'.jsonl'.length), 'subagents'))) { const log = await changed(file); if (log) found.push(log); } }
    } else {
      const sessions = path.join(source.root, 'sessions'); const oldest = localDay(new Date(since));
      for (let back = 0; back < LOG_DAYS; back++) { const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back); found.push(...await logs(path.join(sessions, String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')))); }
      // A session resumed today is written to in its first day's folder: the reporting day comes from each report's own time.
      const names = async (folder: string, pattern: RegExp) => { try { return (await fs.promises.readdir(folder)).filter((name) => pattern.test(name)); } catch { return []; } };
      if (Date.now() - (this.olderAt.get(source.root) ?? 0) >= OLDER_EVERY) {
        this.olderAt.set(source.root, Date.now());
        // Newest first: a recent thread is the likeliest to be resumed, and the listing stops at VISITED entries.
        const newest = async (folder: string, pattern: RegExp) => (await names(folder, pattern)).sort().reverse();
        for (const year of await newest(sessions, /^\d{4}$/)) for (const month of await newest(path.join(sessions, year), /^\d{2}$/)) for (const day of await newest(path.join(sessions, year, month), /^\d{2}$/)) if (`${year}-${month}-${day}` < oldest) found.push(...await logs(path.join(sessions, year, month, day)));
      } else for (const [file, state] of this.files) {
        // Between those looks, the older rollouts already being counted, under either name.
        const day = folderDay(file); const under = path.relative(sessions, file); if (state.engine !== 'codex' || !day || day >= oldest || under.startsWith('..') || path.isAbsolute(under)) continue;
        const log = await changed(file) ?? await changed(`${file}${COMPRESSED}`); if (log) found.push(log);
      }
    }
    return { files: found, cut };
  }
  /** Reads what a log gained up to `size` (its size when listed), a piece at a time; a log that did not grow is not opened. */
  private async read(engine: Engine, file: string, size: number, mtime: number, oldest: string) {
    // A rollout keeps its place under its `.jsonl` name once Codex compresses it, so what was counted is not counted again.
    const key = plainName(file); let state = this.files.get(key); if (!state) { state = { engine, offset: 0, partial: Buffer.alloc(0), model: 'CLI default', total: zero() }; this.files.set(key, state); }
    if (engine === 'codex' && state.mtime !== mtime) { state.mtime = mtime; this.dirty = true; }
    if (isCompressed(file)) return this.readCompressed(engine, file, size, state, oldest);
    // A log that got shorter was rewritten: read it again from its start. Claude's replies count once by id, and a Codex
    // session keeps its running total, so what was counted before is not counted twice.
    if (size < state.offset) { state.offset = 0; state.partial = Buffer.alloc(0); this.dirty = true; }
    if (state.offset >= size) return;
    let handle: fs.promises.FileHandle; try { handle = await fs.promises.open(file, 'r'); } catch { return; }
    try {
      while (state.offset < size) {
        const buffer = Buffer.alloc(Math.min(READ_CHUNK, size - state.offset)); const { bytesRead } = await handle.read(buffer, 0, buffer.length, state.offset); if (!bytesRead) break;
        this.parse(engine, state, buffer.subarray(0, bytesRead), oldest);
      }
    } catch { /* Locked or removed meanwhile: the next read goes on from here. */ }
    finally { await handle.close().catch(() => {}); }
  }
  /**
   * A compressed rollout, decompressed in memory and read from where its `.jsonl` was read to (from its start when it
   * holds less), a piece between two turns of the event loop. One larger than ROLLOUT_LIMIT, or not zstd, is not read
   * until its size changes; one that could not be opened is tried again at the next read.
   */
  private async readCompressed(engine: Engine, file: string, size: number, state: FileState, oldest: string) {
    if (state.packed === size) return;
    let data: Buffer; try { data = await readRollout(file); } catch (error) { const code = String((error as NodeJS.ErrnoException).code ?? ''); if (error instanceof RangeError || code.startsWith('ERR_') || code.startsWith('ZSTD_')) { state.packed = size; this.dirty = true; } return; }
    if (data.length < state.offset) { state.offset = 0; state.partial = Buffer.alloc(0); }
    for (let at = state.offset; at < data.length; at += READ_CHUNK) { this.parse(engine, state, data.subarray(at, Math.min(data.length, at + READ_CHUNK)), oldest); await new Promise((resolve) => setImmediate(resolve)); }
    state.packed = size; this.dirty = true;
  }
  private parse(engine: Engine, state: FileState, piece: Buffer, oldest: string) {
    const data = state.partial.length ? Buffer.concat([state.partial, piece]) : piece; let start = 0;
    for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
      const line = data.subarray(start, end);
      if (line.length <= 2 * 1024 * 1024 && WANTED[engine].some((wanted) => line.includes(wanted))) try { this.line(engine, state, JSON.parse(line.toString()), oldest); } catch { /* Not JSON. */ }
      start = end + 1;
    }
    // A copy: a view would keep the whole piece read in memory until the log grows again.
    state.offset += piece.length; state.partial = data.length - start <= 2 * 1024 * 1024 ? Buffer.from(data.subarray(start)) : Buffer.alloc(0); this.dirty = true;
  }
  private line(engine: Engine, state: FileState, raw: Json, oldest: string) {
    const at = new Date(typeof raw.timestamp === 'string' ? raw.timestamp : NaN); const day = Number.isNaN(at.getTime()) ? null : localDay(at);
    if (engine === 'claude') {
      const usage = raw.message?.usage; const id = raw.message?.id;
      if (raw.type !== 'assistant' || !usage || typeof id !== 'string' || !day) return;
      const next: Tokens = { input: count(usage.input_tokens), output: count(usage.output_tokens), cached: count(usage.cache_read_input_tokens), cacheWrite: count(usage.cache_creation_input_tokens), ...shortWrites(usage) };
      const known = this.seen.get(id);
      if (!known) { if (day < oldest) return; const model = String(raw.message.model ?? 'CLI default'); this.seen.set(id, { day, model, tokens: next }); this.add(day, 'claude', model, next); return; }
      // Another copy of a reply counted already (on the day it was first written): only what it has more counts.
      if (!known.tokens) return; const before = known.tokens; const most = { input: Math.max(before.input, next.input), output: Math.max(before.output, next.output), cached: Math.max(before.cached, next.cached), cacheWrite: Math.max(before.cacheWrite, next.cacheWrite), cacheWrite5m: Math.max(before.cacheWrite5m ?? 0, next.cacheWrite5m ?? 0) };
      if (most.input === before.input && most.output === before.output && most.cached === before.cached && most.cacheWrite === before.cacheWrite && most.cacheWrite5m === (before.cacheWrite5m ?? 0)) return;
      this.add(known.day, 'claude', known.model, { input: most.input - before.input, output: most.output - before.output, cached: most.cached - before.cached, cacheWrite: most.cacheWrite - before.cacheWrite, cacheWrite5m: most.cacheWrite5m! - (before.cacheWrite5m ?? 0) }); known.tokens = most;
      return;
    }
    if (raw.type === 'turn_context' && typeof raw.payload?.model === 'string') { state.model = raw.payload.model; return; }
    // A side chat's copy (thread/fork) holds none of the thread's lines, but its running total goes on from the thread's
    // (codex-cli 0.171): its first report is where it starts, less that request's own, as for the run (forkStart).
    if (raw.type === 'session_meta') { if (typeof raw.payload?.forked_from_id === 'string' && raw.payload.forked_from_id && !state.total.input && !state.total.output) state.fork = true; return; }
    const total = raw.type === 'event_msg' && raw.payload?.type === 'token_count' ? raw.payload.info?.total_token_usage : null; if (!total) return;
    if (state.fork) { const start = forkStart(raw.payload.info); state.total = { input: start.input, output: start.output, cached: start.cached, cacheWrite: start.cacheWrite }; state.fork = undefined; }
    // What the session's running total gained since its last report counts on the day of this report.
    const next = { input: count(total.input_tokens), output: count(total.output_tokens), cached: count(total.cached_input_tokens), cacheWrite: count(total.cache_write_input_tokens) };
    const gained = { input: Math.max(0, next.input - state.total.input), output: Math.max(0, next.output - state.total.output), cached: Math.max(0, next.cached - state.total.cached), cacheWrite: Math.max(0, next.cacheWrite - state.total.cacheWrite) };
    // Never lower: a rewritten log read again from its start must not count its earlier reports again.
    state.total = { input: Math.max(next.input, state.total.input), output: Math.max(next.output, state.total.output), cached: Math.max(next.cached, state.total.cached), cacheWrite: Math.max(next.cacheWrite, state.total.cacheWrite) }; if (day && day >= oldest) this.add(day, 'codex', state.model, gained);
  }
}
