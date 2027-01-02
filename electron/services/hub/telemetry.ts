import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { CLIEngineConfig } from '../../../shared/types';
import { timed } from '../storage/host-health';
import type { BuiltInRunningSession, EngineInfo } from '../../../shared/ipc';
import { localDay, newTokens, type UsageRecord, type PriceRate } from '../../../shared/hub';
import { baseModel, billedGemini, builtInRate, hermesIncluded, SHORT_CACHE_WRITE } from '../../../shared/model-prices';
import { readGeminiRequests } from './gemini-usage';
import { HERMES_ID } from '../../../shared/hermes';
import { isCompressed, plainName, readRolloutSync } from './rollouts';

type Json = Record<string, any>;
interface Snapshot { key: string; model: string; input: number; output: number; cached: number; cacheWrite: number; /** Of `cacheWrite`, for 5 minutes (Claude; absent: none). */ cacheWrite5m?: number; reasoning: number | null; context: UsageRecord['context'];
  /** The local day the event was logged on. Codex reports a running total, so a Codex run counts on its latest day. */
  day?: string;
  /** When it was logged (ISO): a reply's time, which the run's `timestamp` (when it started) is not. */
  at?: string;
  /** Claude Code compacted the conversation here: no tokens of its own, only what the context holds afterwards (null when it did not say). */
  compacted?: true;
  /** A subagent's request or reply (Claude Code's subagent transcripts, agy's subagent conversations): the run's tokens, never its model or context. */
  sub?: true;
  /** A resumed Claude conversation's context and last reply as the run starts (setResumeSource): no tokens of its own. */
  carried?: true;
  /** Tokens the run used outside its CLI's log (a suggested reply Trace asked for, addSuggestion): counted, but never the run's model or context. */
  extra?: true;
  /** Codex's running total as each earlier day ended, oldest first: a run over midnight counts on each day what it used then. */
  earlier?: DayEnd[] }
type DayEnd = { day: string; model: string; input: number; output: number; cached: number; cacheWrite: number };
const reported = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const number = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
/** Of a Claude reply's cache writes, those kept for 5 minutes (`cache_creation`), as a field to add; none adds nothing. */
export const shortWrites = (usage: Json): { cacheWrite5m?: number } => { const short = number(usage.cache_creation?.ephemeral_5m_input_tokens); return short ? { cacheWrite5m: short } : {}; };
export function parseUsage(engine: 'claude' | 'codex', raw: Json, fallbackModel: string): Snapshot | null {
  const snapshot = parseSnapshot(engine, raw, fallbackModel); const at = new Date(typeof raw.timestamp === 'string' ? raw.timestamp : NaN);
  if (snapshot && !Number.isNaN(at.getTime())) { snapshot.day = localDay(at); snapshot.at = at.toISOString(); }
  return snapshot;
}
function parseSnapshot(engine: 'claude' | 'codex', raw: Json, fallbackModel: string): Snapshot | null {
  if (engine === 'claude') {
    // A compaction (/compact, or Claude Code's own when the context fills) writes a boundary with the tokens kept. The
    // last reply before it carried the whole old context, so without this a channel read as near its limit until the
    // agent next answered: "near limit, write a handoff" right after compacting (2026-11-22).
    if (raw.type === 'system' && raw.subtype === 'compact_boundary' && typeof raw.uuid === 'string') { const kept = number(raw.compactMetadata?.postTokens); return { key: `compact:${raw.uuid.slice(0, 100)}`, model: fallbackModel, input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: null, context: kept > 0 ? { used: kept, limit: 0 } : null, compacted: true }; }
    if (raw.type !== 'assistant' || !raw.message?.id || !raw.message?.usage) return null;
    const u = raw.message.usage;
    if (!reported(u.input_tokens) || !reported(u.output_tokens)) return null;
    // The reply's whole prompt (new, cached and newly cached input) plus its output is what the next turn carries.
    // The transcript does not record the window size, so the limit stays 0 (unknown) here; runUsage adds the size the
    // running Claude reported (setContextWindow), and without one no percentage is derived.
    const used = number(u.input_tokens) + number(u.cache_read_input_tokens) + number(u.cache_creation_input_tokens) + number(u.output_tokens);
    return { key: String(raw.message.id).slice(0, 200), model: String(raw.message.model ?? fallbackModel), input: number(u.input_tokens), output: number(u.output_tokens), cached: number(u.cache_read_input_tokens), cacheWrite: number(u.cache_creation_input_tokens), ...shortWrites(u), reasoning: typeof u.reasoning_tokens === 'number' ? number(u.reasoning_tokens) : null, context: used > 0 ? { used, limit: 0 } : null };
  }
  const event = raw.type === 'event_msg' ? raw.payload : raw;
  if (event?.type !== 'token_count' || !event.info?.total_token_usage) return null;
  const u = event.info.total_token_usage; if (!reported(u.input_tokens) || !reported(u.output_tokens)) return null; const last = event.info.last_token_usage; const limit = number(event.info.model_context_window);
  return { key: 'cumulative', model: fallbackModel, input: number(u.input_tokens), output: number(u.output_tokens), cached: number(u.cached_input_tokens), cacheWrite: number(u.cache_write_input_tokens), reasoning: typeof u.reasoning_output_tokens === 'number' ? number(u.reasoning_output_tokens) : null, context: limit > 0 && last ? { used: number(last.input_tokens) + number(last.output_tokens), limit } : null };
}
/**
 * The running total a forked Codex thread's first token report (`info`) started from: its total less that request's own
 * (`last_token_usage`). Without that, the whole total is taken as inherited, so the request goes uncounted rather than
 * the thread's tokens counted twice. A run's usage (a side chat's) and the daily totals (any rollout whose session_meta
 * has `forked_from_id`) both start from it.
 */
export function forkStart(info: Json | undefined): { input: number; output: number; cached: number; cacheWrite: number; reasoning: number } {
  const total = info?.total_token_usage ?? {}; const last = info?.last_token_usage ?? {}; const less = (name: string) => Math.max(0, number(total[name]) - number(last[name]));
  return { input: less('input_tokens'), output: less('output_tokens'), cached: less('cached_input_tokens'), cacheWrite: less('cache_write_input_tokens'), reasoning: less('reasoning_output_tokens') };
}
function inherited(raw: Json, snapshot: Snapshot): Snapshot {
  const start = forkStart((raw.type === 'event_msg' ? raw.payload : raw)?.info);
  return { ...snapshot, input: start.input, output: start.output, cached: start.cached, cacheWrite: start.cacheWrite, reasoning: snapshot.reasoning === null ? null : start.reasoning };
}
/**
 * Subagent transcripts are looked for this many folders deep under `subagents/` (a workflow's agents are two down), among
 * at most this many entries, and at most this many are read, the newest: a live run walks them every few seconds.
 */
const SUBAGENT_DEPTH = 3; const SUBAGENT_ENTRIES = 50000; const SUBAGENTS = 2000;
/** A subagent transcript; `name` is its path under `subagents/` with `/`, since two workflow runs' agents can share a file name. */
export interface SubagentLog { name: string; file: string }
type WalkStep = { readdir: string } | { stat: string };
/** Where Claude Code writes subagent transcripts, written once for the synchronous and the asynchronous reader. */
function* walkSubagents(folder: string, deepest = SUBAGENT_DEPTH): Generator<WalkStep, SubagentLog[], any> {
  const found: SubagentLog[] = []; const folders: [string, string, number][] = [[folder, '', 0]]; let entries = 0;
  for (let next = folders.shift(); next && entries < SUBAGENT_ENTRIES; next = folders.shift()) {
    const [dir, prefix, depth] = next; let items: fs.Dirent[]; try { items = yield { readdir: dir }; } catch { continue; }
    for (const item of items.slice(0, SUBAGENT_ENTRIES - entries)) {
      entries++;
      if (item.isDirectory()) { if (depth < deepest) folders.push([path.join(dir, item.name), `${prefix}${item.name}/`, depth + 1]); }
      else if (item.isFile() && /^agent-[\w-]+\.jsonl$/.test(item.name)) found.push({ name: prefix + item.name, file: path.join(dir, item.name) });
    }
  }
  if (found.length <= SUBAGENTS) return found;
  const dated: [SubagentLog, number][] = []; for (const log of found) try { dated.push([log, ((yield { stat: log.file }) as fs.Stats).mtimeMs]); } catch { /* Removed meanwhile. */ }
  return dated.sort((a, b) => b[1] - a[1]).slice(0, SUBAGENTS).map(([log]) => log);
}
/**
 * A Claude conversation's subagent transcripts: `agent-*.jsonl` anywhere under `<conversation>/subagents/`. The Task tool
 * writes them there directly; a workflow writes its agents to `workflows/<run id>/`, beside files such as journal.jsonl
 * that are not transcripts. `deepest`: how many folders down to look (0: the Task tool's only).
 */
export function subagentLogs(folder: string, deepest = SUBAGENT_DEPTH): SubagentLog[] {
  const walk = walkSubagents(folder, deepest); let step = walk.next();
  while (!step.done) { const at = step.value; let value: unknown; try { value = 'readdir' in at ? fs.readdirSync(at.readdir, { withFileTypes: true }) : fs.statSync(at.stat); } catch (error) { step = walk.throw(error); continue; } step = walk.next(value); }
  return step.value;
}
/** `subagentLogs` without blocking: for DayUsage, which reads every conversation of the last 60 days. */
export async function subagentLogsAsync(folder: string): Promise<SubagentLog[]> {
  const walk = walkSubagents(folder); let step = walk.next();
  while (!step.done) { const at = step.value; let value: unknown; try { value = 'readdir' in at ? await fs.promises.readdir(at.readdir, { withFileTypes: true }) : await fs.promises.stat(at.stat); } catch (error) { step = walk.throw(error); continue; } step = walk.next(value); }
  return step.value;
}
/** Sizes of a Claude conversation's subagent transcripts, by their path under `subagents/`. */
function subagentSizes(file: string) {
  const sizes = new Map<string, number>();
  for (const log of subagentLogs(path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents'))) try { sizes.set(log.name, fs.statSync(log.file).size); } catch { /* Removed meanwhile. */ }
  return sizes;
}
/**
 * The rate for a model: one the person entered in Settings first (an exact match, else the same model written another
 * way: case, spaces or dots for dashes, a release date, so "Claude Opus 5.5" also prices `claude-opus-5-5` and its dated
 * IDs), else the provider's published price (shared/model-prices.ts). A rate entered for a context-size variant such as
 * `[1m]` prices only that variant.
 */
export function rateFor(model: string, rates: PriceRate[], day?: string): PriceRate | undefined {
  const base = baseModel(model);
  return rates.find((r) => r.model === model) ?? (base ? rates.find((r) => baseModel(r.model) === base) : undefined) ?? builtInRate(model, day);
}
/**
 * What tokens cost at the model's rate. A Hermes model a subscription includes (hermesIncluded: the Claude subscription
 * through Hermes, OpenAI Codex, or a row Hermes marked included) costs nothing: it is not billed by the token, and its
 * API price would be spend that never happened (docs/hermes.md, Cost). Cache writes kept for 5 minutes cost less than the
 * 1-hour rate of the published list; a rate the person entered is theirs for every cache write. `day`: when they were
 * used (YYYY-MM-DD), since a published price can change; today when not given.
 */
export function usageCost(usage: UsageRecord, rates: PriceRate[], day?: string): number | null {
  if (usage.engine === 'hermes' && hermesIncluded(usage.model)) return 0;
  const rate = rateFor(usage.model, rates, day); if (!rate) return null;
  const input = usage.engine === 'codex' ? Math.max(0, usage.input - usage.cached) : usage.input;
  const short = rates.includes(rate) ? 0 : Math.min(usage.cacheWrite, usage.cacheWrite5m ?? 0);
  // A Gemini cache write is input Trace set apart (billedGemini): a rate entered with none for it prices it as input, never as free.
  const write = rate.cacheWrite || (/^gemini-/.test(baseModel(rate.model)) ? rate.input : 0);
  return (input * rate.input + usage.output * rate.output + usage.cached * rate.cacheRead + (usage.cacheWrite - short + short * SHORT_CACHE_WRITE) * write) / 1000000;
}
/**
 * Another computer's run priced with this computer's rates, so every estimate follows the rates configured here: each
 * model's tokens at its own rate (`models`, from 1.60), or, from an older Trace that synced only totals, all of them at
 * the run's model's. A model with no rate leaves it unpriced.
 */
export function repriced(usage: UsageRecord, rates: PriceRate[]): UsageRecord {
  // Nothing read of it (an incomplete run, or an agent that reported nothing): unknown, as runUsage has it, not $0.00.
  // A record from a Trace before eventCount has its tokens to go by: one with any is priced.
  if ((usage.incomplete || usage.unreported) && !usage.eventCount && !(usage.input + usage.output + usage.cached + (usage.cacheWrite ?? 0))) return { ...usage, cost: null, costBasis: 'unpriced' };
  // A Hermes run's `:free` model other than its own is its suggested replies' (runUsage prices them so): nothing.
  const free = (model: string) => usage.engine === 'hermes' && model !== usage.model && /:free$/i.test(model);
  // Its tokens come without their days: priced as of the day it started here, as this computer's own days are (localDay).
  const started = new Date(usage.timestamp ?? NaN); const day = Number.isNaN(started.getTime()) ? undefined : localDay(started);
  const parts = usage.models?.length ? usage.models.map((part) => free(part.model) ? 0 : usageCost({ ...usage, ...part, cacheWrite5m: part.cacheWrite5m }, rates, day)) : [usageCost(usage, rates, day)];
  const cost = parts.some((part) => part === null) ? null : parts.reduce<number>((sum, part) => sum + part!, 0);
  return { ...usage, cost, costBasis: cost === null ? 'unpriced' : 'configured-model-rates' };
}
/** The tokens a session limit counts: new tokens, as shown everywhere in Trace (cache re-reads are not counted). */
export function totalTokens(usage: UsageRecord) { return newTokens(usage); }
/** Where a subagent transcript was read to; `grown`: when it last gained something (only recent ones are read between walks). */
interface SubagentState { offset: number; partial: Buffer; file?: string; grown?: number }
interface Watcher { requiresThread: boolean; baseline: Snapshot | null; claudeHome: string; run: BuiltInRunningSession; config: CLIEngineConfig; start: number; file: string | null; offset: number; partial: Buffer; model: string;
  /** Claude subagent transcripts read so far, by their path under `subagents/`; `walked`: when every one was last checked. */
  subagents?: Map<string, SubagentState>; walked?: number; timer?: ReturnType<typeof setInterval>; polling: boolean; stopped: boolean; thread: string | null; logDir: string;
  /** Reads of the CLI's usage log that failed in a row, and whether the person was told. */
  errors?: number; reported?: boolean;
  /** A run taken up again after a restart (adopt): its transcript's lines up to this byte were there before, not new. */
  quietUntil?: number;
  /** A conversation the run switched to whose transcript has not been found yet; the window is told once it is. */
  following?: string;
  /** The thread a Codex chat said it is in (setCodexThread): its rollout is found by it, not by the folder or the CLI's log. */
  named?: string;
  /** While the CLI's log is not found: since when it has been looked for, and when to look next. */
  searching?: number; nextFind?: number;
  /** The last look found Codex rollouts this run could be but could not tell apart: if none is ever chosen, its usage is unknown, not zero (finish). */
  unmatched?: boolean;
  /** A resumed Codex rollout that was compressed: the `.jsonl` it would be written back to, looked for first. */
  resumed?: string }
/** Totals of a run's recorded usage, kept between reads: `list()` runs every 30 s and grows with a year of history. */
interface UsageGroup { model: string; day: string; input: number; output: number; cached: number; cacheWrite: number; cacheWrite5m: number; /** Only suggested replies' tokens (addSuggestion). */ extra?: boolean }
/**
 * What one model's tokens of a day cost. A suggested reply on a model its provider gives free (`:free`; Hermes' is on one,
 * HERMES_SUGGEST_MODEL) costs nothing: one such unpriced group made the whole run's cost unknown. A turn's own `:free`
 * model stays unpriced (docs/hermes.md).
 */
const groupCost = (engine: UsageRecord['engine'], group: UsageGroup, rates: PriceRate[]) => group.extra && /:free$/i.test(group.model) ? 0 : usageCost({ ...group, engine } as unknown as UsageRecord, rates, group.day);
/** Tokens as a bot's run record has them (`BotRun.usage`): `input` holds the cache too; `costUsd` only where there is a known price. */
export interface SpentUsage { input: number; output: number; costUsd?: number }
/** All of a prompt, cached or not: Codex's input has its cached input in it already, the others' has not. */
const wholeInput = (engine: UsageRecord['engine'], usage: Pick<UsageRecord, 'input' | 'cached' | 'cacheWrite'>) => engine === 'codex' ? usage.input : usage.input + usage.cached + usage.cacheWrite;
/** What one day's work on one model cost; null: no known price. */
export interface DayCost { day: string; cost: number | null }
/** How long after a session's next run began its last one may still have written a line. */
const RUN_OVERLAP_MS = 60_000;
interface RunTotals { meta: Json; groups: Map<string, UsageGroup>; model: string | null; reasoning: number | null; context: UsageRecord['context']; lastReply?: string; events: number }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * A Gemini CLI run. It writes no log of its own: its requests are rows of its conversation's file (gemini-usage.ts), so
 * the run is tied to a conversation, and counts that file's rows from `baseline` on.
 */
interface GeminiWatch { run: BuiltInRunningSession; config: CLIEngineConfig; start: number; timer?: ReturnType<typeof setInterval>; stopped: boolean;
  /** The conversation the run writes to, once known: a chat seat says it when it is ready, a resumed channel has it from the start, and a terminal's new one is looked for. */
  conversation: string | null;
  /** Rows the file held before this run could have written any: an earlier run's, or the person's own use. */
  baseline: number;
  /** Rows read so far, and the file's size and times then: the file is opened again only when those change. */
  rows: number; stamp: string;
  /** Conversations Gemini CLI already had when the run started, so one of them is never taken for this run's new one. */
  known: Set<string>;
  /** When a terminal's new conversation was last looked for. */
  looked: number;
  /** Its subagents' conversations (agy writes each to a file of its own), read as the conversation is; when they were last looked for. */
  subagents: Map<string, GeminiRows>; subLooked: number }
/** Where one of a Gemini run's conversation files was read to: the rows before `baseline` are not the run's. */
interface GeminiRows { baseline: number; rows: number; stamp: string }
/** How often a Gemini run's conversation file is checked, and its new conversation looked for (each look lists agy's conversations). */
const GEMINI_EVERY = 2000; const GEMINI_FIND_EVERY = 6000;
export class TelemetryService {
  private database: DatabaseSync;
  private watches = new Map<string, Watcher>();
  private baselines = new Map<string, { file?: string; offset: number; usage: Snapshot | null; subagents?: Map<string, number>; carried?: Snapshot; resumed?: string }>();
  isConversationActive(engine: 'claude' | 'codex', id: string) { return [...this.watches.values()].some((watch) => !watch.stopped && watch.run.engine === engine && (watch.config.resumeId === id || Boolean(watch.file && path.basename(watch.file).includes(id)) || (engine === 'claude' ? !watch.config.resumeId && watch.run.runId === id : watch.thread === id))); }
  setResumeSource(runId: string, file: string, engine: 'claude' | 'codex', model: string) {
    const size = fs.statSync(file).size; let usage: Snapshot | null = null; let actualModel = model || 'CLI default';
    // The resumed run counts what the rollout's running total gains after its last report. After a long tool output that
    // report can be further back than 256 KB, and without it the whole conversation would count again, so look further.
    // A resumed Claude conversation counts only its new replies, but starts with its context and last reply (its last reply
    // or compaction before now), so the idle compact, near-limit and handoff offers see it before Claude answers again.
    let carried: Snapshot | null = null;
    // A rollout Codex compressed (`.jsonl.zst`) is read decompressed. Codex then writes the resumed thread to a `.jsonl`
    // (where was not seen: its own name without `.zst` is looked at first, see find), read from its start.
    const packed = engine === 'codex' && isCompressed(file); const whole = packed ? readRolloutSync(file) : null; const length = whole ? whole.length : size;
    const fd = whole ? -1 : fs.openSync(file, 'r'); try { for (const tail of [262144, 2097152, 8388608]) { let bytes: Buffer = Buffer.alloc(Math.min(length, tail)); if (whole) bytes = whole.subarray(length - bytes.length); else fs.readSync(fd, bytes, 0, bytes.length, length - bytes.length); for (const line of bytes.toString().split('\n')) {
      if (engine === 'codex' && (line.includes('token_count') || line.includes('turn_context'))) try { const event = JSON.parse(line); if (event.type === 'turn_context' && typeof event.payload?.model === 'string') actualModel = event.payload.model; usage = parseUsage(engine, event, actualModel) ?? usage; } catch {}
      if (engine === 'claude' && (line.includes('"usage"') || line.includes('compact_boundary'))) try { const event = parseUsage(engine, JSON.parse(line), actualModel); if (event && (event.context || event.compacted)) carried = event; } catch {}
    } if (usage || carried || bytes.length === length) break; } } finally { if (fd >= 0) fs.closeSync(fd); }
    // A resumed Claude conversation's subagent transcripts were counted by the runs that wrote them; only what they gain now is this run's.
    this.baselines.set(runId, { ...(packed ? { resumed: plainName(file) } : { file }), offset: packed ? 0 : size, usage, subagents: engine === 'claude' ? subagentSizes(file) : new Map(), ...(carried ? { carried: { key: `carried:${runId}`, model: carried.model, input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: null, context: carried.context, ...(carried.at ? { at: carried.at } : {}), carried: true } } : {}) });
  }
  /**
   * A Claude run moved to another conversation inside its terminal (`/clear`, `/resume`), so Claude Code writes there
   * from now on. The old transcript is read to its end first. A transcript that already exists counts only what it gains
   * from here (its earlier replies belong to the runs that wrote them); a new one counts from its start.
   */
  follow(runId: string, conversationId: string) {
    const w = this.watches.get(runId); if (!w || w.stopped || w.run.engine !== 'claude') return;
    if ((w.file ? path.basename(w.file, '.jsonl') : w.config.resumeId ?? w.run.runId) === conversationId) return;
    this.poll(w);
    w.config = { ...w.config, resumeId: conversationId }; w.file = null; w.offset = 0; w.partial = Buffer.alloc(0); w.subagents = undefined; w.walked = undefined; w.searching = undefined; w.nextFind = undefined; w.following = conversationId; w.quietUntil = undefined;
    // Kept at once (apart from conversationId, which names a transcript that exists), so a run the runner keeps through a
    // restart is taken up in this conversation, from here (adopt).
    try { const record = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(runId); if (record) this.database.prepare('UPDATE metadata SET value=? WHERE run=?').run(JSON.stringify({ ...JSON.parse(String(record.value)), following: conversationId }), runId); } catch { /* Followed by this run only. */ }
    try {
      const file = this.find(w);
      if (file) { const subagents = subagentSizes(file); w.file = file; w.offset = fs.statSync(file).size; for (const log of subagentLogs(path.join(path.dirname(file), conversationId, 'subagents'))) this.reached.run(runId, log.file, subagents.get(log.name) ?? 0); this.reached.run(runId, file, w.offset); if (subagents.size) w.subagents = new Map([...subagents].map(([name, offset]) => [name, { offset, partial: Buffer.alloc(0) }])); }
    } catch { /* Found by the next read. */ }
    this.poll(w);
  }
  private assigned = new Set<string>(); private closed = false; private closing = false;
  /** Custom agents' runs going on, with how many turns' tokens each has recorded. */
  private customs = new Map<string, number>();
  /**
   * A custom agent's run started (docs/custom-agents.md). Trace reads no files of its: the run is recorded (start, end,
   * agent) so Sessions lists it, and an ACP chat's own reports count (addAgentUsage); with none, it says tokens were not reported.
   */
  /**
   * Hermes Agent (`agentId` hermes, docs/hermes.md) is recorded as engine `hermes`: its tokens are priced from Trace's rates
   * by the model they name (model-prices.ts reads its provider-qualified IDs), count in the totals and are synced.
   */
  startCustom(run: { runId: string; sessionId: string; cwd: string }, model: string, agent: string, agentId = '') {
    if (this.closed) return;
    this.database.prepare('INSERT OR REPLACE INTO metadata(run,value) VALUES(?,?)').run(run.runId, JSON.stringify({ runId: run.runId, sessionId: run.sessionId, engine: agentId === HERMES_ID ? 'hermes' : 'custom', model: model.slice(0, 200), agent: agent.slice(0, 200), cwd: run.cwd, timestamp: new Date().toISOString() }));
    this.customs.set(run.runId, 0); this.totals.delete(run.runId); const usage = this.runUsage(run.runId); if (usage) this.publish(usage);
  }
  /**
   * What a custom agent's ACP chat reported: a turn's tokens (counted as it says them, input outside the cache as the
   * spec's `totalTokens` sums them), or the session's cost so far (kept, not added: the agent says the whole). Nothing is
   * priced from Trace's rates: the agent's model may be anything.
   */
  addAgentUsage(runId: string, usage: { tokens?: { input: number; output: number; cached: number; cacheWrite: number; reasoning: number | null }; cost?: number; model?: string }) {
    const turns = this.customs.get(runId); if (turns === undefined || this.closed) return;
    const record = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(runId); if (!record) return; const meta = JSON.parse(String(record.value)) as Json;
    // The run id is in the key: usage rows' keys are shared across runs (a Claude reply counts once), so a bare turn number
    // would count only the first run to record it.
    // The model the session said it was on (Hermes' default when none was chosen), so the turn is priced as that model.
    const model = usage.model && /^[\w.:/@+-]{1,200}$/.test(usage.model) ? usage.model : String(meta.model);
    if (usage.tokens) { this.customs.set(runId, turns + 1); const snapshot: Snapshot = { key: `acp:${runId}:${turns + 1}`, model, ...usage.tokens, context: null, day: localDay(new Date()), at: new Date().toISOString() }; this.upsert.run(runId, snapshot.key, JSON.stringify(snapshot)); }
    if (usage.cost !== undefined) this.database.prepare('UPDATE metadata SET value=? WHERE run=?').run(JSON.stringify({ ...meta, reportedCost: usage.cost }), runId);
    this.totals.delete(runId); const updated = this.runUsage(runId); if (updated) this.publish(updated);
  }
  private geminiWatches = new Map<string, GeminiWatch>();
  /** Where Gemini CLI keeps its data (null: nowhere, as in most tests), and how a terminal's new conversation is found; main sets both. */
  geminiHome: (profile?: string) => string | null = () => null;
  findGeminiConversation: (cwd: string, since: number, known: ReadonlySet<string>, profile?: string) => string | null = () => null;
  /** The conversations of a Gemini conversation's subagents, however deep (agy's summary list, geminiSubagents); main sets it. */
  findGeminiSubagents: (conversation: string, profile?: string) => string[] = () => [];
  private geminiFile(id: string, profile?: string) { const home = this.geminiHome(profile); return home && UUID.test(id) ? path.join(home, 'conversations', `${id.toLowerCase()}.db`) : null; }
  /** A conversation file's size and times, with its write-ahead log's: a running agy writes there first, and the file itself can stay as it was for a while. */
  private geminiStamp(file: string) { return [file, file + '-wal'].map((name) => { try { const stat = fs.statSync(name); return `${stat.size}:${stat.mtimeMs}`; } catch { return '-'; } }).join('|'); }
  /**
   * A Gemini CLI run started. Its usage is counted from its conversation's file once that is known; a resumed
   * conversation counts only the rows it gains from here.
   */
  startGemini(run: BuiltInRunningSession, config: CLIEngineConfig) {
    const start = Date.now(); const home = this.geminiHome(run.accountProfileId); let names: string[] = []; try { if (home) names = fs.readdirSync(path.join(home, 'conversations')); } catch { /* No conversations yet. */ }
    const known = new Set(names.filter((name) => name.endsWith('.db') && UUID.test(name.slice(0, -3))).map((name) => name.slice(0, -3).toLowerCase()));
    const watch: GeminiWatch = { run, config, start, stopped: false, conversation: null, baseline: 0, rows: 0, stamp: '', known, looked: 0, subagents: new Map(), subLooked: 0 };
    this.database.prepare('INSERT OR REPLACE INTO metadata(run,value) VALUES(?,?)').run(run.runId, JSON.stringify({ runId: run.runId, sessionId: run.sessionId, engine: 'gemini', model: config.model || 'Gemini CLI default', cwd: run.cwd, timestamp: new Date(start).toISOString() })); this.totals.delete(run.runId);
    this.geminiWatches.set(run.runId, watch);
    if (config.resumeId) this.setGeminiConversation(run.runId, config.resumeId);
    watch.timer = setInterval(() => timed('telemetry-poll', () => this.pollGemini(watch)), GEMINI_EVERY); watch.timer.unref?.();
  }
  /**
   * The thread a Codex chat's app server opened (its `ready`): its rollout is the one named after it, however many Codex
   * runs share the folder (a chat and its side chat always do). A run whose rollout was found already keeps it.
   */
  setCodexThread(runId: string, threadId: string) {
    const w = this.watches.get(runId); const id = threadId.toLowerCase(); if (!w || w.run.engine !== 'codex' || !UUID.test(id) || w.file || this.closed) return;
    w.named = id; w.thread = id; w.nextFind = 0;
  }
  /**
   * The conversation a Gemini CLI run writes to: a chat seat's, as it reports it when ready, or a terminal's, as Gemini
   * CLI prints it on quitting. One that existed before the run counts from the rows it has now; a new one from its start.
   */
  setGeminiConversation(runId: string, conversationId: string) {
    const w = this.geminiWatches.get(runId); const id = conversationId.toLowerCase(); if (!w || !UUID.test(id) || w.conversation === id || this.closed) return;
    // What the conversation it leaves gained is read first.
    if (w.conversation) this.pollGemini(w, true);
    const file = this.geminiFile(id, w.run.accountProfileId); let baseline = 0;
    if (file && w.known.has(id)) baseline = readGeminiRequests(file, Number.MAX_SAFE_INTEGER)?.rows ?? 0;
    w.conversation = id; w.baseline = baseline; w.rows = baseline; w.stamp = ''; w.subagents = new Map(); w.subLooked = 0;
    try { const record = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(runId); if (record) { this.database.prepare('UPDATE metadata SET value=? WHERE run=?').run(JSON.stringify({ ...JSON.parse(String(record.value)), conversationId: id }), runId); this.totals.delete(runId); } } catch { /* Usage is still counted. */ }
    this.pollGemini(w, true);
  }
  /**
   * Reads what a Gemini CLI run's conversation, and its subagents' conversations, gained. Each request is one event,
   * named by its conversation and row, so a row counts once however often it is read, and for one run only (tally). The
   * last row read is read again: Gemini CLI can still be adding to it. A subagent's conversation is found by its parent
   * in agy's summary list (`parent_conversation_id`, agy 1.5); one that was there before the run counts from the rows it
   * has when found. The day's totals read every conversation file already, so they count subagents once, apart from this.
   */
  private pollGemini(w: GeminiWatch, force = false) {
    if (this.closed) return;
    try {
      if (!w.conversation) {
        // A chat seat says which conversation is its own (setGeminiConversation), so none is looked for: with two seats
        // in one folder, a look could take the other's.
        if (w.config.engine === 'gemini' && w.config.chat) return;
        // A terminal's new conversation: the one Gemini CLI has made in this folder since the run started, when there is
        // exactly one (two Gemini channels in one folder are not told apart: neither is guessed at).
        const now = Date.now(); if (!force && now - w.looked < GEMINI_FIND_EVERY) return; w.looked = now;
        const found = this.findGeminiConversation(w.run.cwd, w.start, w.known, w.run.accountProfileId); if (!found) return;
        if ([...this.geminiWatches.values()].some((other) => other !== w && other.conversation === found.toLowerCase())) return;
        this.setGeminiConversation(w.run.runId, found); return;
      }
      let changed = this.geminiRows(w, w.conversation, w, force, false);
      const now = Date.now();
      if (force || now - w.subLooked >= GEMINI_FIND_EVERY) {
        w.subLooked = now;
        for (const id of this.findGeminiSubagents(w.conversation, w.run.accountProfileId).map((item) => item.toLowerCase())) if (UUID.test(id) && !w.subagents.has(id)) {
          const file = this.geminiFile(id, w.run.accountProfileId); const baseline = file && w.known.has(id) ? readGeminiRequests(file, Number.MAX_SAFE_INTEGER)?.rows ?? 0 : 0;
          w.subagents.set(id, { baseline, rows: baseline, stamp: '' });
        }
      }
      for (const [id, state] of w.subagents) try { changed = this.geminiRows(w, id, state, force, true) || changed; } catch { /* This subagent's file is read again at the next check. */ }
      if (changed) { this.totals.delete(w.run.runId); const usage = this.runUsage(w.run.runId); if (usage) this.publish(usage); }
    } catch { /* Read again at the next check: a file Gemini CLI is replacing, or a busy database. */ }
  }
  /** Records what one of a Gemini run's conversation files gained since `state`; whether anything did. */
  private geminiRows(w: GeminiWatch, conversation: string, state: GeminiRows, force: boolean, sub: boolean): boolean {
    const file = this.geminiFile(conversation, w.run.accountProfileId); if (!file) return false;
    const stamp = this.geminiStamp(file); if (!force && stamp === state.stamp) return false;
    const read = readGeminiRequests(file, Math.max(state.baseline, state.rows - 1)); if (!read) return false;
    let changed = false; const started = localDay(new Date(w.start));
    const own = !this.writing; if (own) { this.database.exec('BEGIN'); this.writing = true; }
    try {
      for (const request of read.requests) {
        if (request.row < state.baseline) continue;
        const snapshot: Snapshot = { key: `gemini:${conversation}:${request.row}`, model: request.model, input: request.input, output: request.output, cached: request.cached, cacheWrite: request.cacheWrite, reasoning: request.thinking || null, context: null, day: request.at === null ? started : localDay(new Date(request.at * 1000)),
          // agy writes whole seconds: the second's end, so a turn's first request is never from before its message (usageBetween).
          ...(request.at === null ? {} : { at: new Date(request.at * 1000 + 999).toISOString() }), ...(sub ? { sub: true as const } : {}) };
        const old = this.select.get(w.run.runId, snapshot.key);
        if (old) { const prev = JSON.parse(String(old.snapshot)) as Snapshot; const fresh = (of: Snapshot) => of.input + of.cacheWrite; if (fresh(prev) >= fresh(snapshot) && prev.output >= snapshot.output && prev.cached >= snapshot.cached) continue;
          // Its new input is one amount, whichever of the two it is billed as.
          if (fresh(prev) > fresh(snapshot)) { snapshot.input = prev.input; snapshot.cacheWrite = prev.cacheWrite; } for (const key of ['output', 'cached'] as const) snapshot[key] = Math.max(snapshot[key], prev[key]); }
        this.upsert.run(w.run.runId, snapshot.key, JSON.stringify(snapshot)); changed = true;
      }
      if (own) this.database.exec('COMMIT');
    } catch (error) { if (own) try { this.database.exec('ROLLBACK'); } catch { /* Not open. */ } throw error; }
    finally { if (own) this.writing = false; }
    state.rows = read.rows; state.stamp = stamp;
    return changed;
  }
  /** Each run's totals as last read from the database; a run's entry goes when its rows or metadata change. */
  private totals = new Map<string, RunTotals | null>();
  private select!: StatementSync; private upsert!: StatementSync; private reached!: StatementSync; private step!: StatementSync; private writing = false;
  /** Context window sizes Claude reported for running runs (a chat's reply, a terminal's status line), by run. */
  private windows = new Map<string, number>();
  /** The tokens in context a run reported with its window (a Gemini chat's `usage_update`): its conversation file has none. */
  private inUse = new Map<string, number>();
  /** A run's context window as Claude reported it (with what is in use, as Gemini reports it); its usage is published again so the bar fills at once. */
  setContextWindow(runId: string, size: number, used?: number) {
    if (!Number.isInteger(size) || size < 1000 || size > 100_000_000 || (used !== undefined && (!Number.isInteger(used) || used < 0)) || (this.windows.get(runId) === size && this.inUse.get(runId) === used) || this.closed) return;
    this.windows.set(runId, size); if (used !== undefined) this.inUse.set(runId, used);
    const usage = this.runUsage(runId); if (usage) this.publish(usage);
  }
  /**
   * A suggested reply Trace asked a small model for, for this chat run (chat/suggest.ts): its tokens join the run's
   * usage, priced at that model's rate, on today. `id` names it, so the same one counts once. Unknown runs are ignored.
   */
  addSuggestion(runId: string, id: string, usage: { model: string; input: number; output: number; cached: number; reasoning: number | null }) {
    if (this.closed || !this.database.prepare('SELECT 1 FROM metadata WHERE run=?').get(runId)) return;
    const snapshot: Snapshot = { key: `suggestion:${id}`.slice(0, 200), model: usage.model, output: usage.output, cached: usage.cached, ...billedGemini(usage, new Date()), reasoning: usage.reasoning, context: null, day: localDay(new Date()), at: new Date().toISOString(), extra: true };
    this.upsert.run(runId, snapshot.key, JSON.stringify(snapshot)); this.totals.delete(runId);
    const record = this.runUsage(runId); if (record) this.publish(record);
  }
  /** Told once per run when its usage log keeps failing to read (main shows it); token limits depend on that log. */
  onError: (run: BuiltInRunningSession, message: string) => void = () => {};
  /** Each new line of a run's own transcript (not a subagent's), for live coaching; never the lines before a resume. */
  onLine: (run: BuiltInRunningSession, config: CLIEngineConfig, raw: Json) => void = () => {};
  /** A run's terminal switched conversation (see `follow`) and its transcript was found: resume and history go there now. */
  onConversation: (run: BuiltInRunningSession, conversationId: string) => void = () => {};
  constructor(readonly root: string, private rates: () => PriceRate[], private publish: (usage: UsageRecord) => void, private stopAtLimit: (run: BuiltInRunningSession) => void, private claudeHome = process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude'), private codexHome = process.env.CODEX_HOME ?? path.join(homedir(), '.codex')) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 }); this.database = new DatabaseSync(path.join(root, 'usage.db'));
    // With WAL, NORMAL keeps the database whole after a crash and skips a disk flush per commit on the main process; a power cut can lose the last few reads, which the next start reads again from the logs.
    this.database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS usage(run TEXT NOT NULL, event TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(run,event)); CREATE TABLE IF NOT EXISTS metadata(run TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE INDEX IF NOT EXISTS usage_event ON usage(event); CREATE TABLE IF NOT EXISTS progress(run TEXT NOT NULL, file TEXT NOT NULL, offset INTEGER NOT NULL, PRIMARY KEY(run,file));');
    // What a Codex run's running total gained with each report, and when: the total alone (`usage`) cannot say what one turn used (usageBetween).
    // A table of its own, which an older Trace does not read: among the usage rows it would count the run twice.
    this.database.exec('CREATE TABLE IF NOT EXISTS codex_steps(run TEXT NOT NULL, step TEXT NOT NULL); CREATE INDEX IF NOT EXISTS codex_steps_run ON codex_steps(run);');
    const cutoff = new Date(Date.now() - 366 * 86400000).toISOString(); this.database.prepare('DELETE FROM metadata WHERE json_extract(value,\'$.timestamp\') < ?').run(cutoff); this.database.exec('DELETE FROM usage WHERE run NOT IN(SELECT run FROM metadata); DELETE FROM progress WHERE run NOT IN(SELECT run FROM metadata); DELETE FROM codex_steps WHERE run NOT IN(SELECT run FROM metadata);');
    this.select = this.database.prepare('SELECT snapshot FROM usage WHERE run=? AND event=?'); this.upsert = this.database.prepare('INSERT INTO usage(run,event,snapshot) VALUES(?,?,?) ON CONFLICT(run,event) DO UPDATE SET snapshot=excluded.snapshot');
    this.step = this.database.prepare('INSERT INTO codex_steps(run,step) VALUES(?,?)');
    // How far each of a Claude run's transcripts was read, so a run the background runner kept is taken up where it was (adopt).
    this.reached = this.database.prepare('INSERT INTO progress(run,file,offset) VALUES(?,?,?) ON CONFLICT(run,file) DO UPDATE SET offset=excluded.offset');
    // Codex log folders a run could not remove when it ended (a locked Windows TUI log) go now: no run has started yet.
    let left: fs.Dirent[] = []; try { left = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && UUID.test(entry.name)); } catch { /* Nothing to remove. */ }
    for (const entry of left) void fs.promises.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => { /* Still locked: tried again next start. */ });
  }
  prepare(run: BuiltInRunningSession, config: CLIEngineConfig, info: EngineInfo, launch: { args: string[]; env: Record<string, string> }) {
    if (config.engine === 'claude' && !config.resumeId && info.supportsSessionId) launch.args.push('--session-id', run.runId);
    if (config.engine === 'codex' && info.supportsConfig) { const logDir = path.join(this.root, run.runId); fs.mkdirSync(logDir, { recursive: true, mode: 0o700 }); launch.args.push('--config', `log_dir=${JSON.stringify(logDir.replace(/\\/g, '/'))}`); }
  }
  /**
   * A Claude run the background runner kept while Trace was closed, taken up again (pty-manager adopt): followed in the
   * conversation it was last in, from where each of its transcripts was read to (progress), so what it did while Trace
   * was closed counts, once. A transcript Trace never read for it (a subagent started meanwhile) counts from its start;
   * a run recorded before progress was kept counts from now. Its recorded start is kept, and the lines already there are
   * not passed on as new (onLine). Codex keeps one running total that a resumed run counts from a baseline Trace does
   * not keep, so a kept Codex run is not followed again.
   */
  adopt(run: BuiltInRunningSession, config: CLIEngineConfig, claudeHome = this.claudeHome) {
    if (run.engine !== 'claude' || this.watches.has(run.runId) || this.closed) return;
    let kept: Record<string, unknown> | null = null; try { const record = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(run.runId); if (record) kept = JSON.parse(String(record.value)) as Record<string, unknown>; } catch { kept = null; }
    // A switch it made (/clear, /resume) whose transcript was not written yet is followed too (follow keeps it as `following`).
    const id = (value: unknown) => typeof value === 'string' && UUID.test(value) ? value : undefined;
    const pending = id(kept?.following); const conversation = pending ?? id(kept?.conversationId);
    const followed = conversation ? { ...config, resumeId: conversation } : config;
    const saved = new Map(this.database.prepare('SELECT file, offset FROM progress WHERE run=?').all(run.runId).map((row) => [String(row.file), Number(row.offset)] as const));
    const size = (file: string) => { try { return fs.statSync(file).size; } catch { return 0; } };
    // A run recorded before read positions were kept counts from now; one recorded since counts a transcript it never read from its start.
    const from = (file: string) => Math.min(saved.get(file) ?? (kept?.progress ? 0 : size(file)), size(file));
    let quietUntil = 0;
    try {
      // The path its positions were kept under, where there is one: found again from the folder, its case could differ.
      const known = conversation ? [...saved.keys()].find((file) => path.basename(file) === `${conversation}.jsonl` && fs.existsSync(file)) : undefined;
      const file = known ?? this.find({ run, config: followed, claudeHome } as Watcher);
      if (file) {
        quietUntil = size(file); const subagents = new Map<string, number>();
        for (const log of subagentLogs(path.join(path.dirname(file), path.basename(file, '.jsonl'), 'subagents'))) subagents.set(log.name, from(log.file));
        this.baselines.set(run.runId, { file, offset: from(file), usage: null, subagents });
      }
    } catch { /* Found by the first read, from its start. */ }
    this.start(run, followed, claudeHome, { meta: kept, quietUntil });
    // Told to the window once its transcript is found, as a switch followed while Trace was open is.
    const watch = this.watches.get(run.runId); if (watch && pending && pending !== id(kept?.conversationId)) watch.following = pending;
  }
  start(run: BuiltInRunningSession, config: CLIEngineConfig, claudeHome = this.claudeHome, adopted: { meta: Record<string, unknown> | null; quietUntil: number } | null = null) {
    const kept = adopted?.meta ?? null;
    const baseline = this.baselines.get(run.runId); this.baselines.delete(run.runId);
    const watch: Watcher = { requiresThread: false, baseline: baseline?.usage ?? null, claudeHome, run, config, start: Date.now(), file: baseline?.file ?? null, offset: baseline?.offset ?? 0, partial: Buffer.alloc(0), model: config.model || baseline?.usage?.model || (typeof kept?.model === 'string' ? kept.model : '') || 'CLI default', polling: false, stopped: false, thread: null, logDir: path.join(this.root, run.runId), ...(baseline?.subagents?.size ? { subagents: new Map([...baseline.subagents].map(([name, offset]) => [name, { offset, partial: Buffer.alloc(0) }])) } : {}), ...(adopted?.quietUntil ? { quietUntil: adopted.quietUntil } : {}), ...(baseline?.resumed ? { resumed: baseline.resumed } : {}) };
    // `progress`: its read positions are kept (a transcript with none was not read yet), unlike a run recorded before they were.
    if (!kept) this.database.prepare('INSERT OR REPLACE INTO metadata(run,value) VALUES(?,?)').run(run.runId, JSON.stringify({ runId: run.runId, sessionId: run.sessionId, engine: run.engine, model: watch.model, cwd: run.cwd, timestamp: new Date(watch.start).toISOString(), ...(run.engine === 'claude' ? { progress: true } : {}) }));
    else if (!kept.progress) this.database.prepare('UPDATE metadata SET value=? WHERE run=?').run(JSON.stringify({ ...kept, progress: true }), run.runId);
    if (baseline?.carried && !kept) this.upsert.run(run.runId, baseline.carried.key, JSON.stringify(baseline.carried));
    this.totals.delete(run.runId);
    // Where a resumed transcript and its subagents start counting for this run, kept for a restart (adopt).
    if (baseline?.file && run.engine === 'claude') try { this.reached.run(run.runId, baseline.file, baseline.offset); const folder = path.join(path.dirname(baseline.file), path.basename(baseline.file, '.jsonl'), 'subagents'); for (const [name, offset] of baseline.subagents ?? []) this.reached.run(run.runId, path.join(folder, name), offset); } catch { /* Counted from where the next read gets to. */ }
    if (run.engine === 'codex') for (const other of this.watches.values()) { if (other.run.engine === 'codex' && other.run.cwd === run.cwd && !other.stopped) { other.requiresThread = true; watch.requiresThread = true; } }
    this.watches.set(run.runId, watch); watch.timer = setInterval(() => timed('telemetry-poll', () => this.poll(watch)), 750);
    if (baseline?.carried && !kept) { const usage = this.runUsage(run.runId); if (usage) this.publish(usage); }
    this.poll(watch);
  }
  private find(w: Watcher): string | null {
    if (w.run.engine === 'claude') {
      const root = path.join(w.claudeHome, 'projects');
      // Claude names project folders after the cwd with non-alphanumerics replaced; try that before scanning.
      const direct = path.join(root, w.run.cwd.replace(/[^a-zA-Z0-9]/g, '-'), (w.config.resumeId ?? w.run.runId) + '.jsonl');
      try { if (fs.existsSync(direct) && fs.lstatSync(direct).isFile()) return direct; } catch { /* Fall back to scanning. */ }
      try { for (const d of fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).slice(0, 5000)) { const file = path.join(root, d.name, (w.config.resumeId ?? w.run.runId) + '.jsonl'); if (fs.existsSync(file) && fs.lstatSync(file).isFile()) return file; } } catch { /* CLI has not written structured output yet. */ }
      return null;
    }
    if (w.resumed && !this.assigned.has(w.resumed)) try { if (fs.lstatSync(w.resumed).isFile()) return w.resumed; } catch { /* Not written back there (yet): looked for as a new rollout. */ }
    if (w.named) w.thread = w.named;
    else try {
      for (const entry of fs.readdirSync(w.logDir).slice(0, 10)) { const log = path.join(w.logDir, entry); if (!fs.lstatSync(log).isFile()) continue; const size = fs.statSync(log).size; const fd = fs.openSync(log, 'r'); const data = Buffer.alloc(Math.min(size, 128000)); try { fs.readSync(fd, data, 0, data.length, Math.max(0, size - data.length)); } finally { fs.closeSync(fd); } const match = data.toString().match(/(?:thread_id|session_id)[=:]?\s*["']?([0-9a-f]{8}-[0-9a-f-]{27})/i); if (match) w.thread = match[1]; }
    } catch { /* Per-run TUI log is optional. */ }
    const matches: string[] = [];
    // Codex names rollout folders by local date; keep UTC folders for older releases and tests.
    const folders = new Set<string>();
    for (let day = 0; day < 3; day++) {
      const date = new Date(w.start - day * 86400000);
      folders.add(path.join(w.config.accountProfileId ? w.claudeHome : this.codexHome, 'sessions', String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')));
      folders.add(path.join(w.config.accountProfileId ? w.claudeHome : this.codexHome, 'sessions', String(date.getUTCFullYear()), String(date.getUTCMonth() + 1).padStart(2, '0'), String(date.getUTCDate()).padStart(2, '0')));
    }
    for (const dir of folders) {
      // A running thread's rollout is a `.jsonl`: Codex compresses only older ones.
      try { for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).slice(-500)) {
        const file = path.join(dir, name); if (this.assigned.has(file) || !fs.lstatSync(file).isFile() || fs.statSync(file).mtimeMs < w.start - 2000) continue;
        if (w.thread) { if (name.includes(w.thread)) return file; continue; }
        // Read session metadata only; never expose conversation contents to the renderer.
        const fd = fs.openSync(file, 'r'); const buffer = Buffer.alloc(64000); let count: number; try { count = fs.readSync(fd, buffer, 0, buffer.length, 0); } finally { fs.closeSync(fd); }
        try { const meta = JSON.parse(buffer.subarray(0, count).toString().split('\n')[0]); if (meta.type === 'session_meta' && meta.payload?.cwd === w.run.cwd && Date.parse(meta.timestamp ?? meta.payload.timestamp) >= w.start - 2000) matches.push(file); } catch { /* Partial metadata. */ }
      } } catch { /* Date folder not created. */ }
    }
    // Same-cwd sessions need an explicit thread association. Do not guess.
    // The exiting watcher still participates in ambiguity checks during its final
    // poll. A short run may not have created its rollout at the initial poll.
    const ambiguous = w.requiresThread || [...this.watches.values()].filter((other) => other.run.engine === 'codex' && other.run.cwd === w.run.cwd && (other === w || !other.stopped)).length > 1;
    w.unmatched = matches.length > 0 && (ambiguous || matches.length > 1);
    return !ambiguous && matches.length === 1 ? matches[0] : null;
  }
  private poll(w: Watcher) {
    if (w.polling) return; w.polling = true;
    try {
      if (!w.file) {
        // After a minute without it, the log is looked for every 5 s, not every read: for Codex each look reads the run's
        // log and up to six date folders of rollouts, and two Codex channels in one folder may never tell theirs apart.
        const now = Date.now(); if (!w.stopped && now < (w.nextFind ?? 0)) return;
        w.file = this.find(w); if (w.file) this.assigned.add(w.file); else { w.searching ??= now; w.nextFind = now - w.searching < 60000 ? 0 : now + 5000; }
      }
      if (!w.file) return;
      if (w.following) { const id = w.following; w.following = undefined; try { this.onConversation(w.run, id); } catch { /* Telling the window never stops usage. */ } }
      const conversationId = path.basename(w.file).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
      if (conversationId) { const record = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(w.run.runId); if (record) { const metadata = JSON.parse(String(record.value)); if (metadata.conversationId !== conversationId || metadata.following === conversationId) { const { following, ...rest } = metadata; this.database.prepare('UPDATE metadata SET value=? WHERE run=?').run(JSON.stringify({ ...rest, ...(following && following !== conversationId ? { following } : {}), conversationId }), w.run.runId); this.totals.delete(w.run.runId); } } }

      let changed = this.ingest(w, w.file, w, false); let failure: unknown = null;
      // Claude Code writes subagents' (the Task tool's, a workflow's) turns to their own transcripts under the
      // conversation's `subagents/` folder (see subagentLogs). They are this run's usage too, and count toward its token limit.
      if (w.run.engine === 'claude' && conversationId) {
        // Every folder is walked, and every transcript checked, when the conversation moved, at the end, and at most 5 s
        // apart. In between, only the top folder is listed for new agents (the Task tool's), and those that grew in the
        // last minute are read where they were found: a session's many finished agents and workflow runs cost little per
        // read, and a workflow's new agent is found within 5 s.
        const now = Date.now(); const all = changed || w.stopped || now - (w.walked ?? 0) >= 5000; if (all) w.walked = now; const subagents = w.subagents ??= new Map(); const folder = path.join(path.dirname(w.file), conversationId, 'subagents');
        const logs = all ? subagentLogs(folder) : [...subagentLogs(folder, 0).filter((log) => !subagents.get(log.name)?.file), ...[...subagents].flatMap(([name, state]) => state.file && now - (state.grown ?? 0) < 60000 ? [{ name, file: state.file }] : [])];
        for (const log of logs) {
          let state = subagents.get(log.name); if (!state) { state = { offset: 0, partial: Buffer.alloc(0) }; subagents.set(log.name, state); } state.file = log.file;
          // One agent's transcript failing to read (removed since it was listed) must not keep what was read from being published and checked against the limit.
          const before = state.offset; try { changed = this.ingest(w, log.file, state, true) || changed; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') subagents.delete(log.name); else failure ??= error; } if (state.offset !== before) state.grown = now;
        }
      }
      if (changed) { const usage = this.runUsage(w.run.runId); if (usage) { this.publish(usage); if (w.config.engine === 'claude' && w.config.tokenLimits.maxSessionTokens && totalTokens(usage) >= w.config.tokenLimits.maxSessionTokens && !w.stopped) { w.stopped = true; this.stopAtLimit(w.run); } } }
      if (failure) throw failure;
      w.errors = 0;
    } catch (error) {
      // Telemetry failures cannot stop interactive terminal output, but they must not go unnoticed: usage would be
      // wrong, and a session token limit would silently stop working.
      w.errors = (w.errors ?? 0) + 1;
      if (w.errors >= 3 && !w.reported && !this.closed) {
        w.reported = true; const limited = w.config.engine === 'claude' && w.config.tokenLimits.maxSessionTokens !== null;
        this.onError(w.run, `This run's usage could not be read (${String((error as Error).message ?? error).split('\n')[0].slice(0, 120)}), so its usage may be incomplete${limited ? ' and its session token limit is not being enforced' : ''}.`);
      }
    }
    finally { w.polling = false; }
  }
  /**
   * Reads what a transcript gained since `state.offset` and records its usage. A subagent's replies count toward the
   * run's tokens and cost, but its context is its own, not the channel's, so it never sets the run's context.
   */
  private ingest(w: Watcher, file: string, state: { offset: number; partial: Buffer }, subagent: boolean): boolean {
    const size = fs.statSync(file).size; if (size < state.offset) { state.offset = 0; state.partial = Buffer.alloc(0); }
    const count = Math.min(512000, size - state.offset); if (count <= 0) return false;
    const buffer = Buffer.alloc(count); const fd = fs.openSync(file, 'r'); let read: number; try { read = fs.readSync(fd, buffer, 0, count, state.offset); } finally { fs.closeSync(fd); }
    const data = Buffer.concat([state.partial, buffer.subarray(0, read)]); let start = 0; let changed = false; const at = state.offset - state.partial.length;
    // One transaction per read: committed one row at a time, a catch-up read took 1-2 ms a reply line. What was read
    // counts as read only once it is committed, so a failed commit is read again.
    const own = !this.writing; if (own) { this.database.exec('BEGIN'); this.writing = true; }
    try {
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
        if (end - start <= 2 * 1024 * 1024) try {
          const raw = JSON.parse(data.subarray(start, end).toString());
          // A side chat's transcript starts with the conversation it was copied from, each line with its own time (Claude
          // Code 2.1.337): those replies are the other run's, and only what the side chat adds counts for it.
          const copied = w.config.engine === 'claude' && Boolean(w.config.forkOf) && typeof raw.timestamp === 'string' && Date.parse(raw.timestamp) < w.start;
          if (!subagent && !copied && !this.closing && at + start >= (w.quietUntil ?? 0)) try { this.onLine(w.run, w.config, raw); } catch { /* Coaching never affects usage. */ } if (!subagent && raw.type === 'turn_context' && typeof raw.payload?.model === 'string') w.model = raw.payload.model;
          let parsed = w.run.engine === 'gemini' || copied ? null : parseUsage(w.run.engine, raw, w.model); if (parsed && subagent) { if (parsed.compacted) parsed = null; else { parsed.context = null; parsed.sub = true; } }
          // A Codex side chat's rollout (thread/fork) holds none of the thread's lines, but its running total goes on from the
          // thread's (codex-cli 0.171, 2026-12-06): its first report is the thread's total plus that request. That total is the
          // other run's, so it is where this run counts from.
          if (parsed && !w.baseline && w.config.engine === 'codex' && w.config.forkOf) w.baseline = inherited(raw, parsed);
          if (parsed) { if (w.baseline && w.run.engine === 'codex') { for (const key of ['input', 'output', 'cached', 'cacheWrite'] as const) parsed[key] = Math.max(0, parsed[key] - w.baseline[key]); if (parsed.reasoning !== null) parsed.reasoning = Math.max(0, parsed.reasoning - (w.baseline.reasoning ?? 0)); } const old = this.select.get(w.run.runId, parsed.key); if (old) { const prev = JSON.parse(String(old.snapshot)) as Snapshot; for (const key of ['input', 'output', 'cached', 'cacheWrite'] as const) parsed[key] = Math.max(parsed[key], prev[key]); if (prev.cacheWrite5m) parsed.cacheWrite5m = Math.max(parsed.cacheWrite5m ?? 0, prev.cacheWrite5m); if (prev.reasoning !== null) parsed.reasoning = Math.max(parsed.reasoning ?? 0, prev.reasoning);
            if (parsed.key === 'cumulative') { const earlier = [...(prev.earlier ?? []), ...(prev.day && parsed.day && prev.day !== parsed.day ? [{ day: prev.day, model: prev.model, input: prev.input, output: prev.output, cached: prev.cached, cacheWrite: prev.cacheWrite }] : [])]; if (earlier.length) parsed.earlier = earlier; } }
            if (parsed.key === 'cumulative') this.addStep(w.run.runId, old ? JSON.parse(String(old.snapshot)) as Snapshot : null, parsed);
            this.upsert.run(w.run.runId, parsed.key, JSON.stringify(parsed)); changed = true;
          }
        } catch { /* Non-usage events and malformed partial records are ignored. */ }
        start = end + 1;
      }
      if (w.run.engine === 'claude') this.reached.run(w.run.runId, file, at + start);
      if (own) this.database.exec('COMMIT');
    } catch (error) { if (own) try { this.database.exec('ROLLBACK'); } catch { /* Not open. */ } throw error; }
    finally { if (own) this.writing = false; }
    state.offset += read;
    // A copy: a view would keep the whole piece read in memory until the transcript grows again.
    state.partial = data.length - start <= 2 * 1024 * 1024 ? Buffer.from(data.subarray(start)) : Buffer.alloc(0);
    if (changed) this.totals.delete(w.run.runId);
    return changed;
  }
  /**
   * What a Codex run's total grew by with this report. `total` is never below `before` (ingest), so a report repeated, or a
   * total that starts again lower (a resumed or compacted thread), adds nothing, and the steps sum to the run's total.
   */
  private addStep(runId: string, before: Snapshot | null, total: Snapshot) {
    if (!total.at) return; const gained = (key: 'input' | 'output' | 'cached' | 'cacheWrite') => total[key] - (before?.[key] ?? 0);
    const step = { at: total.at, day: total.day, model: total.model, input: gained('input'), output: gained('output'), cached: gained('cached'), cacheWrite: gained('cacheWrite') };
    if (step.input || step.output || step.cached || step.cacheWrite) this.step.run(runId, JSON.stringify(step));
  }
  /** Unreadable preferences leave usage unpriced; they must not stop usage recording or token limits. */
  private safeRates(): PriceRate[] { try { return this.rates(); } catch { return []; } }
  /** A run's recorded usage summed by model and day, read from the database once and again only after it changes. */
  private tally(runId: string): RunTotals | null {
    const kept = this.totals.get(runId); if (kept !== undefined) return kept;
    const meta = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(runId); if (!meta) return null;
    // A Claude reply (by message id) counts once, for the run that recorded it first: before 1.15, a resumed run read its
    // conversation's old subagent transcripts again. Codex keeps one running total per run, so it is never shared.
    const rows = this.database.prepare("SELECT snapshot FROM usage u WHERE run=? AND (event='cumulative' OR NOT EXISTS (SELECT 1 FROM usage o WHERE o.event=u.event AND o.run<>u.run AND o.rowid<u.rowid)) ORDER BY rowid").all(runId);
    return this.sum(runId, JSON.parse(String(meta.value)) as Json, rows);
  }
  private sum(runId: string, value: Json, rows: readonly Record<string, unknown>[]): RunTotals | null {
    // A custom agent's run is listed with no usage rows too: it may report none. So is a run whose log could not be read
    // (finish), so its usage shows as unknown rather than the run missing from Usage.
    const totals: RunTotals | null = rows.length || value.incomplete || value.engine === 'custom' || value.engine === 'hermes' ? { meta: value, groups: new Map(), model: null, reasoning: null, context: null, events: rows.length } : null;
    if (totals) { const started = localDay(new Date(totals.meta.timestamp));
      for (const row of rows) { const snapshot = JSON.parse(String(row.snapshot)) as Snapshot;
        // A compaction: the context is what it kept (unknown when it did not say), until the next reply reports its own.
        if (snapshot.compacted || snapshot.carried) { totals.context = snapshot.context; if (snapshot.at) totals.lastReply = snapshot.at; continue; }
        // Claude writes zero-usage `<synthetic>` entries for API errors; they cost nothing and are not the run's model.
        if (!snapshot.input && !snapshot.output && !snapshot.cached && !snapshot.cacheWrite && !snapshot.reasoning) continue;
        // Cost and new tokens are sums over a run's replies (Codex has one running total), so summing by model and day first gives the same.
        // Codex's total over midnight: each earlier day gets what the total grew by that day, the latest day the rest.
        let before: Pick<DayEnd, 'input' | 'output' | 'cached' | 'cacheWrite'> = { input: 0, output: 0, cached: 0, cacheWrite: 0 };
        for (const part of [...(snapshot.earlier ?? []), { ...snapshot, day: snapshot.day ?? started }]) {
          const key = `${part.model}\n${part.day}`; const group = totals.groups.get(key) ?? { model: part.model, day: part.day, input: 0, output: 0, cached: 0, cacheWrite: 0, cacheWrite5m: 0, extra: true }; totals.groups.set(key, group); if (!snapshot.extra) group.extra = false;
          for (const name of ['input', 'output', 'cached', 'cacheWrite'] as const) group[name] += Math.max(0, part[name] - before[name]); before = part;
        }
        if (snapshot.cacheWrite5m) totals.groups.get(`${snapshot.model}\n${snapshot.day ?? started}`)!.cacheWrite5m += snapshot.cacheWrite5m;
        // The run's model is its own conversation's: not a suggestion's nor a subagent's (a Claude subagent's reply recorded
        // before `sub` was kept is told by its context, which only the conversation's own replies carry).
        if (!snapshot.extra && !snapshot.sub && (totals.meta.engine !== 'claude' || snapshot.context)) totals.model = snapshot.model; if (snapshot.reasoning !== null) totals.reasoning = (totals.reasoning ?? 0) + snapshot.reasoning; if (snapshot.context) { totals.context = snapshot.context; if (snapshot.at) totals.lastReply = snapshot.at; } }
    }
    this.totals.set(runId, totals); return totals;
  }
  runUsage(runId: string, rates = this.safeRates()): UsageRecord | null {
    const totals = this.tally(runId); if (!totals) return null;
    const usage: UsageRecord = { ...totals.meta, input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: totals.reasoning, context: totals.context && { ...totals.context }, cost: null } as UsageRecord; if (totals.model !== null) usage.model = totals.model; if (totals.lastReply) usage.lastReply = totals.lastReply;
    let cost = 0; let priced = true; const days: NonNullable<UsageRecord['days']> = {}; const models = new Map<string, NonNullable<UsageRecord['models']>[number]>();
    for (const group of totals.groups.values()) {
      const event = { ...usage, ...group }; const eventCost = groupCost(usage.engine, group, rates); if (eventCost === null) priced = false; else cost += eventCost;
      const day = days[group.day] ??= { tokens: 0, cost: 0 }; day.tokens += newTokens(event); day.cost = eventCost === null || day.cost === null ? null : day.cost + eventCost;
      const model = models.get(group.model) ?? { model: group.model, input: 0, output: 0, cached: 0, cacheWrite: 0 }; models.set(group.model, model);
      for (const key of ['input', 'output', 'cached', 'cacheWrite'] as const) { usage[key] += group[key]; model[key] += group[key]; }
      if (group.cacheWrite5m) for (const total of [usage, model]) total.cacheWrite5m = (total.cacheWrite5m ?? 0) + group.cacheWrite5m; }
    // Each model's tokens, so another computer prices a run with subagents or suggestions on other models right (repriced).
    if (models.size) usage.models = [...models.values()];
    // Claude's transcript has the tokens in context but not the window; a running Claude reports that elsewhere.
    const window = this.windows.get(runId); const used = this.inUse.get(runId);
    if (used !== undefined && window) usage.context = { used, limit: window };
    else if (usage.context && usage.context.limit === 0 && window) usage.context = { ...usage.context, limit: window };
    // Hermes: priced like a built-in engine's run, from its own reports over ACP (its state.db gives the day's totals).
    if (usage.engine === 'hermes') { const known = priced && totals.events > 0; usage.cost = known ? cost : null; usage.source = 'acp'; usage.costBasis = known ? 'configured-model-rates' : 'unpriced'; usage.eventCount = totals.events; if (totals.events) { usage.confidence = 'reported'; usage.days = days; } else usage.unreported = true; return usage; }
    if (usage.engine === 'custom') {
      // Only what the agent itself said: its cost, and tokens when it gave any. A day's tokens carry no cost then.
      const reported = typeof totals.meta.reportedCost === 'number' ? totals.meta.reportedCost as number : null; delete (usage as Json).reportedCost;
      usage.cost = reported; usage.costBasis = reported === null ? 'unpriced' : 'agent-reported'; usage.source = 'acp'; usage.eventCount = totals.events;
      if (totals.events) { usage.confidence = 'reported'; usage.days = Object.fromEntries(Object.entries(days).map(([day, used]) => [day, { tokens: used.tokens, cost: null }])); } else usage.unreported = true;
      return usage;
    }
    // An incomplete run with nothing read has no cost to tell: unknown, not $0.00.
    const known = priced && (totals.events > 0 || !totals.meta.incomplete);
    usage.cost = known ? cost : null; usage.source = usage.engine === 'claude' ? 'claude-session-jsonl' : usage.engine === 'gemini' ? 'cli-logs' : 'codex-rollout-jsonl'; usage.confidence = 'reported'; usage.costBasis = known ? 'configured-model-rates' : 'unpriced'; usage.eventCount = totals.events; usage.days = days; return usage;
  }
  /** The runs of these sessions (a chat that stopped and started again has several), oldest first, by session; `since` leaves out those that were over by then. */
  private runsOf(sessionIds: readonly string[], since = -Infinity): { run: string; session: string; meta: Json; start: number }[] {
    const sessions = new Map<string, { run: string; session: string; meta: Json; start: number }[]>();
    for (const row of this.database.prepare("SELECT run, value FROM metadata WHERE json_extract(value,'$.sessionId') IN (SELECT value FROM json_each(?)) ORDER BY rowid").all(JSON.stringify(sessionIds))) {
      const meta = JSON.parse(String(row.value)) as Json; const session = String(meta.sessionId); const list = sessions.get(session) ?? []; sessions.set(session, list); list.push({ run: String(row.run), session, meta, start: Date.parse(meta.timestamp) });
    }
    return [...sessions.values()].flatMap((list) => list.sort((a, b) => a.start - b.start).filter((_, index) => !(list[index + 1]?.start < since - RUN_OVERLAP_MS)));
  }
  /** Sums up the runs not summed yet with one query for all of them (tally reads one run at a time). */
  private warm(runs: readonly { run: string; meta: Json }[]) {
    const missing = runs.filter(({ run }) => this.totals.get(run) === undefined); if (!missing.length) return; const rows = new Map<string, Record<string, unknown>[]>();
    for (const row of this.database.prepare("SELECT run, snapshot FROM usage u WHERE run IN (SELECT value FROM json_each(?)) AND (event='cumulative' OR NOT EXISTS (SELECT 1 FROM usage o WHERE o.event=u.event AND o.run<>u.run AND o.rowid<u.rowid)) ORDER BY rowid").all(JSON.stringify(missing.map(({ run }) => run)))) { const run = String(row.run); const list = rows.get(run); if (list) list.push(row); else rows.set(run, [row]); }
    for (const { run, meta } of missing) this.sum(run, meta, rows.get(run) ?? []);
  }
  /**
   * What a chat used in each of these stretches of time (ms; a bot's runs: docs/bots.md, section 2), whichever of its runs
   * it was in: each reply by the time it was logged, a Codex one by what its total gained then (codex_steps). The chat's rows
   * are read once for all of them. A suggested reply is no part of a turn. Where two stretches meet, the later one has it.
   * Nothing for a stretch with no usage; no cost where a model has no known price, or a custom agent's, which says only its session's.
   */
  usageBetween(sessionId: string, stretches: readonly { from: number; to: number }[]): (SpentUsage | undefined)[] {
    if (this.closed || !stretches.length) return stretches.map(() => undefined);
    const order = stretches.map((stretch, index) => ({ ...stretch, index, groups: new Map<string, UsageGroup & { engine: UsageRecord['engine'] }>() })).sort((a, b) => a.from - b.from);
    const runs = this.runsOf([sessionId], order[0].from); const engines = new Map(runs.map(({ run, meta }) => [run, meta.engine as UsageRecord['engine']])); const ids = JSON.stringify(runs.map(({ run }) => run));
    const add = (run: string, snapshot: Snapshot) => {
      const at = Date.parse(snapshot.at ?? ''); if (Number.isNaN(at) || snapshot.compacted || snapshot.carried || snapshot.extra) return;
      let low = 0; let high = order.length; while (low < high) { const middle = (low + high) >> 1; if (order[middle].from <= at) low = middle + 1; else high = middle; }
      const stretch = order[low - 1]; if (!stretch || at > stretch.to) return;
      const engine = engines.get(run)!; const day = snapshot.day ?? localDay(new Date(at)); const key = `${engine}\n${snapshot.model}\n${day}`; const group = stretch.groups.get(key) ?? { engine, model: snapshot.model, day, input: 0, output: 0, cached: 0, cacheWrite: 0, cacheWrite5m: 0 }; stretch.groups.set(key, group);
      for (const name of ['input', 'output', 'cached', 'cacheWrite'] as const) group[name] += snapshot[name]; group.cacheWrite5m += snapshot.cacheWrite5m ?? 0;
    };
    for (const row of this.database.prepare("SELECT run, snapshot FROM usage u WHERE run IN (SELECT value FROM json_each(?)) AND event<>'cumulative' AND NOT EXISTS (SELECT 1 FROM usage o WHERE o.event=u.event AND o.run<>u.run AND o.rowid<u.rowid)").iterate(ids)) add(String(row.run), JSON.parse(String(row.snapshot)) as Snapshot);
    for (const row of this.database.prepare('SELECT run, step FROM codex_steps WHERE run IN (SELECT value FROM json_each(?))').iterate(ids)) add(String(row.run), JSON.parse(String(row.step)) as Snapshot);
    const rates = this.safeRates(); const spent: (SpentUsage | undefined)[] = stretches.map(() => undefined);
    for (const { index, groups } of order) {
      const used = { input: 0, output: 0 }; let cost: number | null = 0;
      for (const group of groups.values()) { if (!group.input && !group.output && !group.cached && !group.cacheWrite) continue; used.input += wholeInput(group.engine, group); used.output += group.output; const part = group.engine === 'custom' ? null : groupCost(group.engine, group, rates); cost = part === null || cost === null ? null : cost + part; }
      if (used.input || used.output) spent[index] = { ...used, ...(cost ? { costUsd: cost } : {}) };
    }
    return spent;
  }
  /** All that each of these sessions used (a task run's channel), by session; none for one that reported nothing. */
  usageOf(sessionIds: readonly string[]): Map<string, SpentUsage> {
    const spent = new Map<string, SpentUsage>(); if (this.closed || !sessionIds.length) return spent;
    const runs = this.runsOf(sessionIds); this.warm(runs); const rates = this.safeRates(); const unpriced = new Set<string>();
    for (const { run, session } of runs) {
      const usage = this.runUsage(run, rates); if (!usage) continue; const input = wholeInput(usage.engine, usage); if (!input && !usage.output) continue;
      const sum = spent.get(session) ?? { input: 0, output: 0 }; sum.input += input; sum.output += usage.output; if (usage.cost) sum.costUsd = (sum.costUsd ?? 0) + usage.cost; else unpriced.add(session); spent.set(session, sum);
    }
    for (const session of unpriced) delete spent.get(session)!.costUsd;
    return spent;
  }
  /** What these sessions' work cost from local day `from` on, each day's models apart. A model that costs nothing by the token (Hermes' subscriptions) has no price to tell. */
  dayCosts(sessionIds: readonly string[], from: string): DayCost[] {
    if (this.closed || !sessionIds.length) return []; const since = new Date(`${from}T00:00:00`).getTime();
    const runs = this.runsOf(sessionIds, since); this.warm(runs); const rates = this.safeRates(); const costs: DayCost[] = [];
    for (const { run, meta } of runs) for (const group of this.tally(run)?.groups.values() ?? []) {
      if (group.day < from) continue; const cost = meta.engine === 'custom' ? null : groupCost(meta.engine, group, rates) || null;
      if (cost !== null || !group.extra) costs.push({ day: group.day, cost });
    }
    return costs;
  }
  /** What a run's own count of tokens cost at the model's rate (a bot's fresh run, which writes no log Trace follows); null: no known price. */
  price(engine: 'claude' | 'codex', model: string, usage: { input: number; output: number; cached: number }, at: Date): number | null {
    return usageCost({ engine, model, ...usage, cacheWrite: 0 } as unknown as UsageRecord, this.safeRates(), localDay(at));
  }
  list(): UsageRecord[] { const rates = this.safeRates(); return this.database.prepare('SELECT run FROM metadata ORDER BY rowid DESC LIMIT 2000').all().map((r) => this.runUsage(String(r.run), rates)).filter((r): r is UsageRecord => r !== null); }
  /**
   * Usage recorded before Trace kept each reply's day counts on the day its run started. For Claude runs, each reply's
   * day is read once from Claude Code's transcripts (in `homes`, by the reply's message id), so older days are right
   * too; replies it cannot find, and Codex runs (one running total), stay as they were. Returns how many were dated.
   */
  backfillDays(homes: string[]): number {
    const marker = path.join(this.root, 'days-backfilled'); if (fs.existsSync(marker)) return 0;
    const missing = this.database.prepare("SELECT u.run, u.event, u.snapshot, json_extract(m.value,'$.conversationId') conversation FROM usage u JOIN metadata m ON m.run=u.run WHERE json_extract(m.value,'$.engine')='claude' AND json_extract(u.snapshot,'$.day') IS NULL").all() as { run: string; event: string; snapshot: string; conversation: string | null }[];
    const days = new Map<string, string>(); const read = new Set<string>(); let looked = false;
    const scan = (file: string) => {
      if (read.has(file)) return; read.add(file);
      let text: string; try { if (fs.statSync(file).size > 256 * 1024 * 1024) return; text = fs.readFileSync(file, 'utf8'); } catch { return; }
      for (const line of text.split('\n')) { if (!line.includes('"usage"')) continue; try { const raw = JSON.parse(line); const at = new Date(raw.timestamp); if (raw.type === 'assistant' && raw.message?.id && !Number.isNaN(at.getTime())) days.set(String(raw.message.id).slice(0, 200), localDay(at)); } catch { /* Partial line. */ } }
    };
    for (const id of new Set(missing.map((row) => row.conversation ?? row.run))) for (const home of homes) {
      let projects: string[] = []; try { projects = fs.readdirSync(path.join(home, 'projects')); looked = true; } catch { continue; }
      for (const project of projects) {
        const file = path.join(home, 'projects', project, id + '.jsonl'); if (!fs.existsSync(file)) continue; scan(file);
        for (const log of subagentLogs(path.join(home, 'projects', project, id, 'subagents'))) scan(log.file);
      }
    }
    let dated = 0; const update = this.database.prepare('UPDATE usage SET snapshot=? WHERE run=? AND event=?');
    // One commit for all of them, not one per reply.
    this.database.exec('BEGIN');
    try { for (const row of missing) { const day = days.get(row.event); if (!day) continue; update.run(JSON.stringify({ ...JSON.parse(row.snapshot), day }), row.run, row.event); dated++; } this.database.exec('COMMIT'); }
    catch (error) { try { this.database.exec('ROLLBACK'); } catch { /* Not open. */ } throw error; }
    if (dated) this.totals.clear();
    // Not when no Claude home could be read (a profile folder offline, locked): marked done, it would never be tried again.
    if (!missing.length || dated || looked) try { fs.writeFileSync(marker, new Date().toISOString(), { mode: 0o600 }); } catch { /* Tried again next start. */ }
    return dated;
  }
  /** A run that was prepared but never started: its resume baseline and Codex log folder go. */
  abandon(runId: string) { this.baselines.delete(runId); const gemini = this.geminiWatches.get(runId); if (gemini) { clearInterval(gemini.timer); this.geminiWatches.delete(runId); } if (!this.watches.has(runId)) try { fs.rmSync(path.join(this.root, runId), { recursive: true, force: true }); } catch { /* Removed at the next start (constructor). */ } }
  /** The CLI's own session file for a run, once it has been located. */
  transcript(runId: string): string | null { return this.watches.get(runId)?.file ?? null; }
  /**
   * A run ended: read the rest of its usage log, up to the size it has now, in steps that leave the app responsive.
   * A log that cannot be read to that point marks the run incomplete, so Usage does not present partial totals as final.
   */
  end(runId: string): Promise<string | null> {
    // A custom agent's run: when it ended. It has no transcript Trace reads.
    if (this.customs.delete(runId)) { try { const record = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(runId); if (record) { this.database.prepare('UPDATE metadata SET value=? WHERE run=?').run(JSON.stringify({ ...JSON.parse(String(record.value)), endedAt: new Date().toISOString() }), runId); this.totals.delete(runId); const usage = this.runUsage(runId); if (usage) this.publish(usage); } } catch { /* Its start stays recorded. */ } return Promise.resolve(null); }
    // A Gemini CLI run: its conversation's last rows, and it has no transcript to hand on.
    const gemini = this.geminiWatches.get(runId); if (gemini) { clearInterval(gemini.timer); gemini.stopped = true; this.pollGemini(gemini, true); this.geminiWatches.delete(runId); return Promise.resolve(null); }
    const w = this.watches.get(runId); if (!w) return Promise.resolve(null);
    clearInterval(w.timer); w.stopped = true;
    // The log's size is taken once it has been found (the first read may be what finds it).
    let target = -1;
    return new Promise<string | null>((resolve) => {
      const step = () => {
        if (this.closed) return resolve(w.file);
        const before = w.offset; this.poll(w); if (target < 0) target = Math.max(this.size(w), w.offset);
        if (w.file && w.offset < target && w.offset !== before) { setImmediate(step); return; }
        this.finish(w, target); resolve(w.file);
      };
      step();
    });
  }
  /** On quit every log is read to its end before the database closes. */
  close() {
    this.closing = true;
    for (const gemini of [...this.geminiWatches.values()]) { clearInterval(gemini.timer); gemini.stopped = true; this.pollGemini(gemini, true); } this.geminiWatches.clear();
    for (const w of [...this.watches.values()]) { clearInterval(w.timer); w.stopped = true; this.poll(w); const target = Math.max(this.size(w), w.offset); for (let before = -1; w.file && w.offset < target && w.offset !== before;) { before = w.offset; this.poll(w); } this.finish(w, target); }
    this.closed = true; this.database.close();
  }
  private size(w: Watcher) { try { return w.file ? fs.statSync(w.file).size : 0; } catch { return 0; } }
  private finish(w: Watcher, target: number) {
    // Also a run whose log was never told apart from another's; one that wrote no log (stopped before a reply) is not.
    if (w.file ? w.offset < target : w.unmatched) try {
      const record = this.database.prepare('SELECT value FROM metadata WHERE run=?').get(w.run.runId);
      if (record) { this.database.prepare('UPDATE metadata SET value=? WHERE run=?').run(JSON.stringify({ ...JSON.parse(String(record.value)), incomplete: true }), w.run.runId); this.totals.delete(w.run.runId); }
      // The window shows the warning now, not only after its next reload of usage.
      const usage = this.closing ? null : this.runUsage(w.run.runId); if (usage) this.publish(usage);
    } catch { /* Storage is closing. */ }
    this.watches.delete(w.run.runId);
    try { fs.rmSync(w.logDir, { recursive: true, force: true }); } catch { /* A locked Windows TUI log is removed at the next start (constructor). */ }
  }
}
