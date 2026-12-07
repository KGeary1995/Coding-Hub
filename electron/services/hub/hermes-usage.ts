import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openGeminiDatabase } from '../cli/gemini-conversations';
import { hermesIncluded } from '../../../shared/model-prices';

/**
 * Hermes Agent's own record of what it used (docs/hermes.md), read only: `<home>/state.db`, SQLite in WAL mode, table
 * `session_model_usage` (schema version 34, Hermes Agent 0.23.6, read 2026-12-06). One row per session, model, billing
 * provider and task (the conversation's own turns, or Hermes' side jobs such as `title_generation`, `approval` and
 * `background_review`, which are model requests too), each a running total of its tokens: `input_tokens` (input outside
 * the cache), `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, with `last_seen` (seconds),
 * and how it was billed (`billing_mode`, `cost_status`, `actual_cost_usd`: billedModel).
 * Every Hermes session writes there, in Trace or not: its terminal, its ACP chats, the one-shot mode and its gateway.
 * Hermes' own estimate (`estimated_cost_usd`) and the session's messages are never read here, nor any other table
 * or file of Hermes' (its `.env` and `auth.json` hold its credentials).
 */
export interface HermesUsageRow { key: string; model: string; input: number; output: number; cached: number; cacheWrite: number; reasoning: number; /** Seconds since 1970. */ at: number;
  /** What the provider billed for the row so far (`actual_cost_usd`, a running total), when Hermes has it; 0 otherwise. */
  actual: number }

/** Hermes' home: `HERMES_HOME`, else `%LOCALAPPDATA%\hermes` on Windows and `~/.hermes` elsewhere (hermes_constants.py). */
export function hermesHome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  const set = env.HERMES_HOME?.trim(); if (set) return set;
  if (platform === 'win32') return path.join(env.LOCALAPPDATA?.trim() || path.join(home, 'AppData', 'Local'), 'hermes');
  return path.join(home, '.hermes');
}
export const hermesDatabase = (home: string) => path.join(home, 'state.db');
/** When the database last changed: its file or its write-ahead log, where a running Hermes writes first. Null when there is none. */
export function hermesStamp(file: string): number | null {
  let stamp: number | null = null;
  for (const name of [file, `${file}-wal`]) try { stamp = Math.max(stamp ?? 0, fs.statSync(name).mtimeMs); } catch { /* Absent. */ }
  return stamp;
}
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const clip = (value: unknown, limit = 200) => typeof value === 'string' ? value.slice(0, limit) : '';
/**
 * The model as Trace names Hermes' models: `provider:model` as Hermes' ACP lists them (`nous:openai/gpt-5.5`), from the
 * row's billing provider and model; the model alone when there is no provider. A model with a colon of its own (`upstage/solar-mini-4-5:free`) still gets its provider: before, it was named without one.
 */
export const hermesModel = (provider: string, model: string) => (provider && !model.startsWith(`${provider}:`) ? `${provider}:${model}` : model) || 'Hermes default';

/**
 * The name the day's totals count a row under, by how Hermes billed it (agent/usage_pricing.py, persistence/conversation/
 * usage.py): a subscription's own use (`billing_mode` `subscription_included`, `cost_status` `included`) is `#included`,
 * which costs nothing (hermesIncluded), unless the provider already says so; one the provider billed (`actual_cost_usd`)
 * is `#actual`, priced at what was billed (DayUsage) rather than at a published rate. Others keep the model's name.
 */
export function billedModel(model: string, mode: string, status: string, actual: number): string {
  if (mode === 'subscription_included' || status === 'included') return hermesIncluded(model) ? model : `${model}#included`;
  return actual > 0 && !hermesIncluded(model) ? `${model}#actual` : model;
}

/**
 * The usage rows that changed since `since` (seconds), or null when the database cannot be read (absent, another layout,
 * locked while Hermes replaces it). Opened read-only, as Gemini CLI's files are.
 */
export function readHermesUsage(file: string, since: number): HermesUsageRow[] | null {
  if (!fs.existsSync(file)) return null; let database: DatabaseSync | null = null;
  try {
    database = openGeminiDatabase(file);
    // How Hermes billed each row (schema 34): read where its database has the columns, so an older one is still counted.
    const columns = new Set((database.prepare("SELECT name FROM pragma_table_info('session_model_usage')").all() as { name: string }[]).map((column) => column.name));
    const billing = ['cost_status', 'actual_cost_usd'].map((name) => columns.has(name) ? name : `NULL AS ${name}`).join(', ');
    const rows = database.prepare(`SELECT session_id, model, billing_provider, billing_base_url, billing_mode, task, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, last_seen, ${billing} FROM session_model_usage WHERE last_seen >= ? LIMIT 20000`).all(since) as Record<string, unknown>[];
    return rows.map((row) => { const actual = typeof row.actual_cost_usd === 'number' && Number.isFinite(row.actual_cost_usd) && row.actual_cost_usd > 0 ? row.actual_cost_usd : 0; return { key: [row.session_id, row.model, row.billing_provider, row.billing_base_url, row.billing_mode, row.task].map((part) => clip(part, 300)).join('\n'), model: billedModel(hermesModel(clip(row.billing_provider, 60), clip(row.model)), clip(row.billing_mode, 60), clip(row.cost_status, 60), actual), input: count(row.input_tokens), output: count(row.output_tokens), cached: count(row.cache_read_tokens), cacheWrite: count(row.cache_write_tokens), reasoning: count(row.reasoning_tokens), at: typeof row.last_seen === 'number' && Number.isFinite(row.last_seen) ? row.last_seen : 0, actual }; });
  } catch { return null; }
  finally { try { database?.close(); } catch { /* Not open. */ } }
}

/** One of the person's Hermes conversations, for Session history (native-sessions.ts): never its messages. */
export interface HermesConversation { id: string; title: string; cwd: string; modified: number; source: string }
/**
 * The person's Hermes conversations, newest first: sessions with at least one message and no parent (a side copy or a
 * subagent's has one), with their title (Hermes writes a short one; the first prompt is not read), folder and last change.
 */
export function hermesConversations(home: string, limit = 500): HermesConversation[] {
  const file = hermesDatabase(home); if (!fs.existsSync(file)) return [];
  let database: DatabaseSync | null = null;
  try {
    database = openGeminiDatabase(file);
    // Archived and hidden ones (Trace archives its suggested replies' sessions) are left out where Hermes has those columns.
    const columns = new Set((database.prepare("SELECT name FROM pragma_table_info('sessions')").all() as { name: string }[]).map((column) => column.name));
    const shown = ['archived', 'hidden'].filter((name) => columns.has(name)).map((name) => ` AND COALESCE(${name}, 0) = 0`).join('');
    const rows = database.prepare(`SELECT id, title, cwd, source, COALESCE(last_activity_at, ended_at, started_at) AS modified FROM sessions WHERE parent_session_id IS NULL AND COALESCE(message_count, 0) > 0${shown} ORDER BY modified DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
    return rows.flatMap((row) => { const id = clip(row.id, 120); return /^[A-Za-z0-9][\w.:-]{0,119}$/.test(id) ? [{ id, title: clip(row.title, 200), cwd: clip(row.cwd, 4096), source: clip(row.source, 40), modified: typeof row.modified === 'number' && Number.isFinite(row.modified) ? row.modified * 1000 : 0 }] : []; });
  } catch { return []; }
  finally { try { database?.close(); } catch { /* Not open. */ } }
}
