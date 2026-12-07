import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hermesConversations, hermesHome, hermesModel, readHermesUsage } from './hermes-usage';
import { DayUsage } from './day-usage';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
/** A Hermes home with a state.db holding the tables Trace reads, laid out as Hermes Agent 0.23.6 lays them (schema version 34). */
function home() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-hermes-')); roots.push(root);
  const database = new DatabaseSync(path.join(root, 'state.db'));
  database.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT NOT NULL, model TEXT, parent_session_id TEXT, started_at REAL NOT NULL, ended_at REAL, message_count INTEGER DEFAULT 0, cwd TEXT, title TEXT, last_activity_at REAL);
    CREATE TABLE session_model_usage (session_id TEXT NOT NULL, model TEXT NOT NULL, billing_provider TEXT NOT NULL DEFAULT '', billing_base_url TEXT NOT NULL DEFAULT '', billing_mode TEXT NOT NULL DEFAULT '', task TEXT NOT NULL DEFAULT '', api_call_count INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0, estimated_cost_usd REAL NOT NULL DEFAULT 0, first_seen REAL, last_seen REAL, PRIMARY KEY (session_id, model, billing_provider, billing_base_url, billing_mode, task));`);
  const set = (session: string, model: string, provider: string, task: string, tokens: [number, number, number, number], at: Date) => database.prepare('INSERT OR REPLACE INTO session_model_usage (session_id, model, billing_provider, task, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, first_seen, last_seen) VALUES (?,?,?,?,?,?,?,?,?,?)').run(session, model, provider, task, ...tokens, at.getTime() / 1000, at.getTime() / 1000);
  return { root, database, set };
}

describe("Hermes Agent's own usage records (state.db)", () => {
  it('finds its home as Hermes does', () => {
    expect(hermesHome({ HERMES_HOME: '/custom' }, 'win32', '/home/me')).toBe('/custom');
    expect(hermesHome({ LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'win32', 'C:\\Users\\me')).toBe(path.join('C:\\Users\\me\\AppData\\Local', 'hermes'));
    expect(hermesHome({}, 'darwin', '/Users/me')).toBe(path.join('/Users/me', '.hermes'));
    expect(hermesModel('nous', 'openai/gpt-5.5')).toBe('nous:openai/gpt-5.5'); expect(hermesModel('', 'claude-opus-5-5')).toBe('claude-opus-5-5');
  });
  it('reads each row read only, and counts what a row gained on the day of its last use', async () => {
    const now = new Date(2026, 11, 6, 15); const yesterday = new Date(2026, 11, 5, 15); const { root, database, set } = home();
    set('local-a', 'openai/gpt-5.5', 'nous', '', [1000, 100, 5000, 0], now);
    set('local-a', 'openai/gpt-5.5', 'nous', 'title_generation', [300, 10, 0, 0], now);
    set('local-b', 'claude-opus-5-5', 'anthropic', '', [50, 50, 0, 1000], yesterday);
    expect(readHermesUsage(path.join(root, 'state.db'), 0)!.map((row) => [row.model, row.input])).toEqual([['nous:openai/gpt-5.5', 1000], ['nous:openai/gpt-5.5', 300], ['anthropic:claude-opus-5-5', 50]]);
    const usage = new DayUsage(() => [], () => [], () => now, null, () => null, () => root);
    await usage.refresh(); const first = usage.days();
    expect(first.days['2026-12-06'].hermes).toMatchObject({ input: 1300, output: 110, cached: 5000, cacheWrite: 0 });
    // GPT-5.5's published price (5 / 30 / 0.5 per million) for today's.
    expect(first.days['2026-12-06'].hermes!.cost).toBeCloseTo((1300 * 5 + 110 * 30 + 5000 * 0.5) / 1e6, 9);
    expect(first.days['2026-12-05'].hermes).toMatchObject({ input: 50, output: 50, cacheWrite: 1000 });
    expect(usage.totals()).toMatchObject({ hermes: 1410, claude: 0, codex: 0 });
    // The conversation goes on: only what its row gained counts.
    set('local-a', 'openai/gpt-5.5', 'nous', '', [1500, 150, 9000, 0], new Date(now.getTime() + 1000)); (usage as unknown as { hermesReadAt: number }).hermesReadAt = 0; (usage as unknown as { hermesStamp: number | null }).hermesStamp = null;
    await usage.refresh(); expect(usage.totals()).toMatchObject({ hermes: 1410 + 550 }); database.close();
  });
  it('keeps its days apart in the saved file, so an older Trace still reads the rest, and reads them back', async () => {
    const now = new Date(2026, 11, 6, 15); const { root, database, set } = home(); set('local-a', 'm', 'nous', '', [10, 10, 0, 0], now); database.close();
    const file = path.join(root, 'day-usage.json'); const usage = new DayUsage(() => [], () => [], () => now, file, () => null, () => root);
    await usage.refresh(); await usage.save();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')); expect(Object.keys(saved.used)).toEqual([]); expect(Object.keys(saved.hermesUsed)).toEqual(['2026-12-06\nhermes']);
    // A later start reads the saved totals and does not count the row again.
    const again = new DayUsage(() => [], () => [], () => now, file, () => null, () => root); await again.refresh(); expect(again.totals()).toMatchObject({ hermes: 20 });
  });
  it('lists the person’s conversations with titles, never their messages; side copies and subagents left out', () => {
    const { root, database } = home(); const add = database.prepare('INSERT INTO sessions (id, source, started_at, message_count, cwd, title, last_activity_at, parent_session_id) VALUES (?,?,?,?,?,?,?,?)');
    add.run('local-a', 'acp', 1, 4, 'C:\\work', 'Fix the build', 100, null); add.run('local-child', 'acp', 2, 4, 'C:\\work', 'child', 200, 'local-a'); add.run('local-empty', 'cli', 3, 0, 'C:\\work', null, 300, null);
    database.close();
    expect(hermesConversations(root)).toEqual([{ id: 'local-a', title: 'Fix the build', cwd: 'C:\\work', source: 'acp', modified: 100000 }]);
    expect(hermesConversations(path.join(root, 'missing'))).toEqual([]);
  });
});
