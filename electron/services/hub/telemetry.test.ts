import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import type { UsageRecord } from '../../../shared/hub';
import { parseUsage, rateFor, repriced, TelemetryService, usageCost } from './telemetry';
import { mainStalls } from '../storage/host-health';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-telemetry-')); roots.push(root);
  const home = path.join(root, 'claude'); const dir = path.join(home, 'projects', '-project'); fs.mkdirSync(dir, { recursive: true });
  return { root, home, dir };
}
const claude = { engine: 'claude' as const, model: '', thinking: { budget_tokens: null }, tokenLimits: { maxOutputTokens: null, maxSessionTokens: null } };
const reply = (id: string, input: number, output: number, at?: string) => JSON.stringify({ type: 'assistant', ...(at ? { timestamp: at } : {}), message: { id, model: 'm', usage: { input_tokens: input, output_tokens: output } } }) + '\n';
const codexTotal = (input: number, output: number) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, output_tokens: output } } } }) + '\n';

describe('price rates', () => {
  const rate = { model: 'Claude Opus 5.5', input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 };
  it('match the CLI\'s model ID when entered as the model\'s name', () => {
    expect(rateFor('claude-opus-5-5', [rate])).toBe(rate);
    expect(rateFor('claude-opus-5-5-20261101', [rate])).toBe(rate);
    expect(rateFor('gpt-6.1-sol', [{ ...rate, model: 'GPT 6.1 Sol' }])?.model).toBe('GPT 6.1 Sol');
    const record = { runId: 'r', sessionId: 's', engine: 'claude', cwd: '/', model: 'claude-opus-5-5', timestamp: new Date().toISOString(), input: 1000000, output: 0, cached: 0, cacheWrite: 0, reasoning: null, context: null, cost: null } satisfies UsageRecord;
    expect(usageCost(record, [rate])).toBe(5);
  });
  it('keep context-size variants and other models apart', () => {
    // A rate entered for the plain model does not price its [1m] variant: the published price does.
    expect(rateFor('claude-opus-5-5[1m]', [rate])).toMatchObject({ model: 'claude-opus-5-5', input: 4 });
    expect(rateFor('claude-opus-5-5[1m]', [{ ...rate, model: 'Claude Opus 5.5 [1m]' }])?.model).toBe('Claude Opus 5.5 [1m]');
    expect(rateFor('claude-opus-5-5-20261101[1m]', [{ ...rate, model: 'claude-opus-5-5[1m]' }])?.model).toBe('claude-opus-5-5[1m]');
    expect(rateFor('claude-opus-5', [rate])?.model).toBe('claude-opus-5'); expect(rateFor('<synthetic>', [{ ...rate, model: '---' }])).toBeUndefined();
  });
  it('price Gemini CLI\'s models by the model, whatever effort, tier or trial its name carries', () => {
    const record = { runId: 'r', sessionId: 's', engine: 'gemini', cwd: '/', model: 'gemini-4-neon', timestamp: new Date().toISOString(), input: 1000000, output: 1000000, cached: 1000000, cacheWrite: 0, reasoning: null, context: null, cost: null } satisfies UsageRecord;
    // $3 input, $15 output (thinking included), $0.15 for input read from the cache.
    expect(usageCost(record, [])).toBeCloseTo(18.15);
    for (const model of ['gemini-4-neon-high', 'gemini-4-neon-xhigh']) expect(usageCost({ ...record, model }, [])).toBeCloseTo(18.15);
    expect(rateFor('gemini-4-hydrogen-tiered-high', [])?.model).toBe('gemini-4-hydrogen'); expect(rateFor('gemini-4-argon-trial', [])?.model).toBe('gemini-4-argon'); expect(rateFor('gemini-3.5-flash-lite', [])?.input).toBe(0.3);
    expect(rateFor('gemini-helium-xhigh', [])).toMatchObject({ model: 'gemini-helium', input: 1.5, output: 7.5, cacheRead: 0.075 });
    expect(rateFor('gemini-9-unknown-high', [])).toBeUndefined();
  });
  it('prices a run’s subagent cache writes, kept for five minutes, at their own rate', () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex')); const runId = randomUUID();
    const line = (id: string, short: number, long: number) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: short + long, cache_creation: { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: long } } } }) + '\n';
    try {
      telemetry.start({ runId, sessionId: 's', engine: 'claude', cwd: '/project', pid: 1 }, claude);
      fs.mkdirSync(path.join(dir, runId, 'subagents'), { recursive: true }); fs.writeFileSync(path.join(dir, `${runId}.jsonl`), line('own', 0, 1e6)); fs.writeFileSync(path.join(dir, runId, 'subagents', 'agent-a.jsonl'), line('sub', 1e6, 0) + line('sub', 1e6, 0)); vi.advanceTimersByTime(60_000);
      // $8 for the conversation's hour, $5 for the subagent's five minutes.
      const [record] = telemetry.list(); expect(record).toMatchObject({ cacheWrite: 2e6, cacheWrite5m: 1e6, models: [{ model: 'claude-opus-5-5', cacheWrite: 2e6, cacheWrite5m: 1e6 }] }); expect(record.cost).toBeCloseTo(13); expect(repriced(record, []).cost).toBeCloseTo(13);
    } finally { telemetry.close(); }
  });
  it('reads how long a Claude reply’s cache writes are kept', () => {
    const reply = (cache_creation?: object) => parseUsage('claude', { type: 'assistant', timestamp: '2026-12-22T12:00:00.000Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 400, ...(cache_creation ? { cache_creation } : {}) } } }, '');
    expect(reply({ ephemeral_5m_input_tokens: 300, ephemeral_1h_input_tokens: 100 })).toMatchObject({ cacheWrite: 400, cacheWrite5m: 300 });
    expect(reply({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 400 })).not.toHaveProperty('cacheWrite5m'); expect(reply()).not.toHaveProperty('cacheWrite5m');
  });
  it('use the published prices when no rate was entered, and an entered rate first', () => {
    const record = { runId: 'r', sessionId: 's', engine: 'claude', cwd: '/', model: 'claude-fable-5-2', timestamp: new Date().toISOString(), input: 1000000, output: 1000000, cached: 1000000, cacheWrite: 1000000, reasoning: null, context: null, cost: null } satisfies UsageRecord;
    // $8 input, $40 output, $0.20 cache reads, $16 for Claude Code's one-hour cache writes.
    expect(usageCost(record, [])).toBeCloseTo(64.2);
    expect(usageCost({ ...record, model: 'claude-fable-5-2-20261101' }, [])).toBeCloseTo(64.2);
    // A subagent's writes are kept for five minutes: $10, not $16. Never more of them than were written, and an entered rate is for both.
    expect(usageCost({ ...record, cacheWrite5m: 1000000 }, [])).toBeCloseTo(58.2); expect(usageCost({ ...record, cacheWrite5m: 500000 }, [])).toBeCloseTo(61.2); expect(usageCost({ ...record, cacheWrite5m: 9000000 }, [])).toBeCloseTo(58.2);
    expect(usageCost({ ...record, cacheWrite5m: 1000000 }, [{ model: 'Claude Fable 5.2', input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }])).toBe(4);
    expect(usageCost(record, [{ model: 'Claude Fable 5.2', input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }])).toBe(4);
    // Codex counts cached input inside its input: 2M input of which 1M cached, at $2 and $0.10, and $10 output.
    expect(usageCost({ ...record, engine: 'codex', model: 'gpt-6.1-sol', input: 2000000, cacheWrite: 0 }, [])).toBeCloseTo(12.1);
    expect(usageCost({ ...record, model: 'a-model-nobody-lists' }, [])).toBeNull();
  });
});

describe('a Claude run the background runner kept while Trace was closed', () => {
  it('is followed again in its conversation, counting what it did meanwhile once, without passing old lines on as new', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 }; const conversation = randomUUID();
    const file = path.join(dir, conversation + '.jsonl'); fs.writeFileSync(file, reply('a', 100, 1));
    const first = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try { first.start(run, { ...claude, resumeId: conversation } as never); vi.advanceTimersByTime(750); expect(first.runUsage(run.runId)).toMatchObject({ input: 100, context: { used: 101 } }); } finally { first.close(); }
    // Trace was closed while Claude went on in the runner.
    fs.appendFileSync(file, reply('b', 900, 2));
    const lines: unknown[] = []; const published: UsageRecord[] = [];
    const again = new TelemetryService(path.join(root, 'telemetry'), () => [], (usage) => published.push(usage), () => {}, home, path.join(root, 'codex')); again.onLine = (_run, _config, raw) => { lines.push(raw); };
    try {
      const before = again.runUsage(run.runId)!.timestamp;
      // Its saved channel settings name no conversation: the one it was last read in is used.
      again.adopt(run, claude); again.setContextWindow(run.runId, 1_000_000); vi.advanceTimersByTime(750);
      expect(again.runUsage(run.runId)).toMatchObject({ input: 1000, output: 3, timestamp: before, context: { used: 902, limit: 1_000_000 } }); expect(lines).toEqual([]);
      fs.appendFileSync(file, reply('c', 50, 1)); vi.advanceTimersByTime(750);
      expect(again.runUsage(run.runId)).toMatchObject({ input: 1050, context: { used: 51 } }); expect(lines).toHaveLength(1);
      // Taken up once only; a Codex run is not.
      again.adopt(run, claude); again.adopt({ ...run, runId: randomUUID(), engine: 'codex' as const }, { ...claude, engine: 'codex' } as never);
      expect((again as unknown as { watches: Map<string, unknown> }).watches.size).toBe(1);
    } finally { again.close(); }
  });
  const service = (root: string, home: string, lines: unknown[] = []) => { const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex')); telemetry.onLine = (_run, _config, raw) => { lines.push(raw); }; return telemetry; };
  it('counts a resumed conversation\'s earlier replies and subagents for it neither before nor after a restart', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 }; const conversation = randomUUID();
    // A conversation made outside Trace, with a subagent: none of it is this run's.
    const file = path.join(dir, conversation + '.jsonl'); fs.writeFileSync(file, reply('old', 300000, 1)); const agents = path.join(dir, conversation, 'subagents'); fs.mkdirSync(agents, { recursive: true }); fs.writeFileSync(path.join(agents, 'agent-old.jsonl'), reply('old-agent', 5000, 1));
    const first = service(root, home);
    try { first.setResumeSource(run.runId, file, 'claude', ''); first.start(run, { ...claude, resumeId: conversation } as never); fs.appendFileSync(file, reply('new', 10, 1)); vi.advanceTimersByTime(750); expect(first.runUsage(run.runId)).toMatchObject({ input: 10 }); } finally { first.close(); }
    // While Trace was closed: one more reply, and a new subagent.
    fs.appendFileSync(file, reply('closed', 20, 1)); fs.writeFileSync(path.join(agents, 'agent-new.jsonl'), reply('new-agent', 400, 1));
    const lines: unknown[] = []; const again = service(root, home, lines);
    try { again.adopt(run, claude); vi.advanceTimersByTime(5000); expect(again.runUsage(run.runId)).toMatchObject({ input: 430, output: 3, context: { used: 21 } }); expect(lines).toEqual([]); } finally { again.close(); }
  });
  it('after a restart, follows a conversation switch made before it, and coaches the first lines of a new transcript', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 }; const cleared = randomUUID();
    fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), reply('a', 100, 1));
    const first = service(root, home);
    // /clear just before Trace closed: the new transcript is written only with the next prompt.
    try { first.start(run, claude); vi.advanceTimersByTime(750); first.follow(run.runId, cleared); } finally { first.close(); }
    const lines: unknown[] = []; const again = service(root, home, lines);
    try {
      again.adopt(run, claude); vi.advanceTimersByTime(750); fs.writeFileSync(path.join(dir, cleared + '.jsonl'), reply('b', 7, 1)); vi.advanceTimersByTime(750);
      expect(again.runUsage(run.runId)).toMatchObject({ input: 107, context: { used: 8 } }); expect(lines).toHaveLength(1);
      // And after another /clear once taken up, the new transcript's lines are coached from its start.
      const next = randomUUID(); again.follow(run.runId, next); fs.writeFileSync(path.join(dir, next + '.jsonl'), reply('c', 3, 1)); vi.advanceTimersByTime(750); expect(lines).toHaveLength(2);
      // Until its transcript is written, a switch is not given out as the conversation (a channel resumes that).
      const empty = randomUUID(); again.follow(run.runId, empty); again.setContextWindow(run.runId, 200_000); expect(again.runUsage(run.runId)?.conversationId).toBe(next);
    } finally { again.close(); }
  });
  it('after a restart, coaches lines written after a /clear in a conversation that was taken up mid-way', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), reply('a', 100, 1) + reply('b', 100, 1));
    const first = service(root, home); try { first.start(run, claude); vi.advanceTimersByTime(750); } finally { first.close(); }
    const lines: unknown[] = []; const again = service(root, home, lines);
    try {
      again.adopt(run, claude); vi.advanceTimersByTime(750); expect(lines).toEqual([]);
      const next = randomUUID(); again.follow(run.runId, next); fs.writeFileSync(path.join(dir, next + '.jsonl'), reply('c', 3, 1)); vi.advanceTimersByTime(750); expect(lines).toHaveLength(1);
    } finally { again.close(); }
  });
  it('counts what a run did while closed from its transcript\'s start when Trace had not read it yet, and from now for a run recorded before read positions were kept', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    const first = service(root, home); try { first.start(run, claude); vi.advanceTimersByTime(750); } finally { first.close(); }
    // Claude Code wrote its transcript only after Trace closed.
    fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), reply('a', 40, 1));
    const again = service(root, home); try { again.adopt(run, claude); vi.advanceTimersByTime(750); expect(again.runUsage(run.runId)).toMatchObject({ input: 40 }); } finally { again.close(); }
    // A run recorded before read positions were kept: what is in its transcript now was read then, or is not known.
    const old = { ...run, runId: randomUUID() }; fs.writeFileSync(path.join(dir, old.runId + '.jsonl'), reply('x', 500, 1));
    const recorder = service(root, home); try { (recorder as unknown as { database: { prepare(sql: string): { run(...values: string[]): void } } }).database.prepare('INSERT INTO metadata(run,value) VALUES(?,?)').run(old.runId, JSON.stringify({ runId: old.runId, sessionId: 's', engine: 'claude', model: 'm', cwd: '/project', timestamp: new Date().toISOString() })); } finally { recorder.close(); }
    const later = service(root, home);
    try { later.adopt(old, claude); vi.advanceTimersByTime(750); expect(later.runUsage(old.runId)?.input ?? 0).toBe(0); fs.appendFileSync(path.join(dir, old.runId + '.jsonl'), reply('y', 6, 1)); vi.advanceTimersByTime(750); expect(later.runUsage(old.runId)).toMatchObject({ input: 6 }); } finally { later.close(); }
  });
});

describe('a side chat (a copy of a Claude conversation, --fork-session)', () => {
  // Claude Code 2.1.337 writes the copy's transcript with every line of the conversation it came from, each with the same
  // message id and time as there, then its own replies (checked live with haiku on 2026-12-05).
  const fork = (parent: string) => ({ ...claude, chat: true, forkOf: parent }) as never;
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const service = (root: string, home: string, lines: unknown[] = []) => { const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex')); telemetry.onLine = (_run, _config, raw) => { lines.push(raw); }; return telemetry; };
  it('counts only its own replies, beside the run that wrote the conversation', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const telemetry = service(root, home);
    const main = { runId: randomUUID(), sessionId: 'main', engine: 'claude' as const, cwd: '/project', pid: 1 }; const side = { ...main, runId: randomUUID(), sessionId: 'side-1', pid: 2 };
    try {
      fs.writeFileSync(path.join(dir, main.runId + '.jsonl'), reply('a', 100, 10, at(-60000)) + reply('b', 200, 20, at(-30000)));
      telemetry.start(main, { ...claude, chat: true } as never); vi.advanceTimersByTime(750);
      telemetry.start(side, fork(main.runId)); fs.writeFileSync(path.join(dir, side.runId + '.jsonl'), reply('a', 100, 10, at(-60000)) + reply('b', 200, 20, at(-30000)) + reply('c', 7, 3, at(5000)));
      vi.advanceTimersByTime(750); await telemetry.end(side.runId);
      expect(telemetry.runUsage(side.runId)).toMatchObject({ input: 7, output: 3, context: { used: 10 } });
      expect(telemetry.runUsage(main.runId)).toMatchObject({ input: 300, output: 30 });
    } finally { telemetry.close(); }
  });
  it('leaves the copied replies to the run that recorded them first by their message ids, even without their times', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const telemetry = service(root, home);
    const main = { runId: randomUUID(), sessionId: 'main', engine: 'claude' as const, cwd: '/project', pid: 1 }; const side = { ...main, runId: randomUUID(), sessionId: 'side-1', pid: 2 };
    try {
      fs.writeFileSync(path.join(dir, main.runId + '.jsonl'), reply('a', 100, 10) + reply('b', 200, 20));
      telemetry.start(main, claude); vi.advanceTimersByTime(750);
      // Lines with no time are not known to be copies: the dedupe by message id keeps each reply with the main run.
      telemetry.start(side, fork(main.runId)); fs.writeFileSync(path.join(dir, side.runId + '.jsonl'), reply('a', 100, 10) + reply('b', 200, 20) + reply('c', 7, 3));
      vi.advanceTimersByTime(750); await telemetry.end(side.runId);
      expect(telemetry.runUsage(side.runId)).toMatchObject({ input: 7, output: 3 }); expect(telemetry.runUsage(main.runId)).toMatchObject({ input: 300, output: 30 });
    } finally { telemetry.close(); }
  });
  it('does not count a conversation Trace never recorded (made outside it) for the copy', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const lines: unknown[] = []; const telemetry = service(root, home, lines);
    const side = { runId: randomUUID(), sessionId: 'side-1', engine: 'claude' as const, cwd: '/project', pid: 2 };
    try {
      telemetry.start(side, fork(randomUUID())); fs.writeFileSync(path.join(dir, side.runId + '.jsonl'), reply('old', 300000, 1, at(-3600000)) + reply('new', 5, 1, at(2000)));
      vi.advanceTimersByTime(750); await telemetry.end(side.runId);
      expect(telemetry.runUsage(side.runId)).toMatchObject({ input: 5, output: 1 }); expect(lines).toHaveLength(1);
    } finally { telemetry.close(); }
  });
});

describe('subagents started by a workflow', () => {
  it('count toward the run, apart from another workflow run\'s agent of the same name and from files that are not transcripts', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    const published: UsageRecord[] = []; const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], (usage) => published.push(usage), () => {}, home, path.join(root, 'codex'));
    try {
      const workflows = path.join(dir, run.runId, 'subagents', 'workflows'); fs.mkdirSync(path.join(workflows, 'one'), { recursive: true }); fs.mkdirSync(path.join(workflows, 'two'), { recursive: true });
      fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), reply('main', 1, 1));
      fs.writeFileSync(path.join(workflows, 'one', 'agent-a.jsonl'), reply('one-a', 10, 1)); fs.writeFileSync(path.join(workflows, 'two', 'agent-a.jsonl'), reply('two-a', 100, 1));
      fs.writeFileSync(path.join(workflows, 'one', 'journal.jsonl'), reply('journal', 5000, 5000));
      telemetry.start(run, claude); vi.advanceTimersByTime(750);
      expect(published.at(-1)).toMatchObject({ input: 111, output: 3 });
      // A workflow agent that writes more while the conversation itself is quiet is read too.
      fs.appendFileSync(path.join(workflows, 'two', 'agent-a.jsonl'), reply('two-a-2', 1000, 1)); vi.advanceTimersByTime(750);
      expect(published.at(-1)).toMatchObject({ input: 1111, output: 4 });
      // So is an agent a later workflow starts, within a few seconds; the folders are not listed on every read meanwhile.
      const readdir = vi.spyOn(fs, 'readdirSync'); const walks = () => readdir.mock.calls.filter(([folder]) => String(folder).startsWith(workflows)).length;
      fs.mkdirSync(path.join(workflows, 'three')); fs.writeFileSync(path.join(workflows, 'three', 'agent-a.jsonl'), reply('three-a', 10000, 1)); vi.advanceTimersByTime(750);
      expect(walks()).toBe(0); vi.advanceTimersByTime(4250);
      expect(walks()).toBeGreaterThan(0); expect(published.at(-1)).toMatchObject({ input: 11111, output: 5 });
      await telemetry.end(run.runId); expect(telemetry.runUsage(run.runId)).toMatchObject({ input: 11111, output: 5 });
    } finally { telemetry.close(); }
  });
  it('never name the run\'s model, and their tokens are kept by model so another computer prices each at its rate', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const said = (id: string, model: string, input: number, output: number) => JSON.stringify({ type: 'assistant', message: { id, model, usage: { input_tokens: input, output_tokens: output } } }) + '\n';
      const agent = path.join(dir, run.runId, 'subagents', 'agent-x.jsonl'); fs.mkdirSync(path.dirname(agent), { recursive: true });
      fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), said('main', 'claude-opus-5-5', 100, 10)); telemetry.start(run, claude); vi.advanceTimersByTime(750);
      // The subagent replies last, on another model.
      fs.writeFileSync(agent, said('x', 'claude-haiku-5-5', 1000, 100)); vi.advanceTimersByTime(5000); await telemetry.end(run.runId);
      const usage = telemetry.runUsage(run.runId)!;
      expect(usage).toMatchObject({ model: 'claude-opus-5-5', input: 1100, output: 110 });
      expect(usage.models).toEqual([{ model: 'claude-opus-5-5', input: 100, output: 10, cached: 0, cacheWrite: 0 }, { model: 'claude-haiku-5-5', input: 1000, output: 100, cached: 0, cacheWrite: 0 }]);
      // Priced so, the other computer's estimate is this computer's.
      expect(repriced({ ...usage, cost: null }, []).cost).toBeCloseTo(usage.cost!, 12);
    } finally { telemetry.close(); }
  });
  it('are counted for a resumed run only by what they gain after the resume', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const file = path.join(dir, run.runId + '.jsonl'); const agent = path.join(dir, run.runId, 'subagents', 'workflows', 'w1', 'agent-x.jsonl'); fs.mkdirSync(path.dirname(agent), { recursive: true });
      fs.writeFileSync(file, reply('main', 1, 1)); fs.writeFileSync(agent, reply('x-1', 500, 50));
      telemetry.start(run, claude); vi.advanceTimersByTime(750); await telemetry.end(run.runId);
      expect(telemetry.runUsage(run.runId)).toMatchObject({ input: 501, output: 51 });
      const resumed = { ...run, runId: randomUUID() }; telemetry.setResumeSource(resumed.runId, file, 'claude', '');
      telemetry.start(resumed, { ...claude, resumeId: run.runId } as never);
      fs.appendFileSync(agent, reply('x-2', 7, 3)); vi.advanceTimersByTime(750); await telemetry.end(resumed.runId);
      expect(telemetry.runUsage(resumed.runId)).toMatchObject({ input: 7, output: 3 });
    } finally { telemetry.close(); }
  });
  it('are dated from their transcripts by the one-time backfill', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const agent = path.join(dir, run.runId, 'subagents', 'workflows', 'w1', 'agent-x.jsonl'); fs.mkdirSync(path.dirname(agent), { recursive: true });
      fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), ''); fs.writeFileSync(agent, reply('x-1', 10, 90));
      telemetry.start(run, claude); vi.advanceTimersByTime(750); await telemetry.end(run.runId);
      fs.writeFileSync(agent, reply('x-1', 10, 90, new Date(2026, 9, 26, 12).toISOString()));
      expect(telemetry.backfillDays([home])).toBe(1); expect(telemetry.runUsage(run.runId)!.days).toEqual({ '2026-10-26': { tokens: 100, cost: null } });
    } finally { telemetry.close(); }
  });
});

describe('suggested replies Trace asked for (1.60)', () => {
  it('count with their chat run at the small model’s price, once each, without becoming the run’s model', () => {
    const { root, home } = setup(); const published: UsageRecord[] = [];
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], (usage) => published.push(usage), () => {}, home, path.join(root, 'codex'));
    try {
      const run = { runId: randomUUID(), sessionId: 's', engine: 'gemini' as const, cwd: '/project', pid: 1 };
      telemetry.startGemini(run, { engine: 'gemini', chat: true, model: 'gemini-4-argon-high' } as never);
      const used = { model: 'gemini-4-hydrogen', input: 16478, output: 194, cached: 0, reasoning: 186 };
      telemetry.addSuggestion(run.runId, 'one', used); telemetry.addSuggestion(run.runId, 'one', used);
      const usage = telemetry.runUsage(run.runId)!;
      expect(usage).toMatchObject({ model: 'gemini-4-argon-high', input: 16478, output: 194, reasoning: 186, context: null });
      expect(usage.cost).toBeCloseTo((16478 * 1.5 + 194 * 7.5) / 1e6, 9); expect(published.at(-1)).toMatchObject({ input: 16478 });
      telemetry.addSuggestion(randomUUID(), 'two', used); expect(telemetry.list()).toHaveLength(1);
    } finally { telemetry.close(); }
  });
});

describe('custom agents’ runs', () => {
  it('are recorded with their agent, start and end, saying when no tokens were reported, and count only what the agent reports', async () => {
    const { root, home } = setup(); const published: UsageRecord[] = [];
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [{ model: 'claude-opus-5-5', input: 100, output: 100, cacheRead: 100, cacheWrite: 100 }], (usage) => published.push(usage), () => {}, home, path.join(root, 'codex'));
    try {
      const quiet = { runId: randomUUID(), sessionId: 'a', cwd: '/project' }; telemetry.startCustom(quiet, 'Agent default', 'Aider');
      await telemetry.end(quiet.runId);
      expect(telemetry.runUsage(quiet.runId)).toMatchObject({ engine: 'custom', agent: 'Aider', model: 'Agent default', unreported: true, input: 0, output: 0, cost: null, costBasis: 'unpriced', endedAt: expect.any(String) });
      // An ACP chat that reports its turns' tokens and its cost: counted as said, never priced from Trace's rates.
      const chat = { runId: randomUUID(), sessionId: 'b', cwd: '/project' }; telemetry.startCustom(chat, 'claude-opus-5-5', 'My ACP agent');
      const turn = { input: 14212, output: 1396, cached: 15149, cacheWrite: 0, reasoning: 871 };
      telemetry.addAgentUsage(chat.runId, { tokens: turn }); telemetry.addAgentUsage(chat.runId, { tokens: turn }); telemetry.addAgentUsage(chat.runId, { cost: 0.01 }); telemetry.addAgentUsage(chat.runId, { cost: 0.042 });
      const usage = telemetry.runUsage(chat.runId)!;
      expect(usage).toMatchObject({ engine: 'custom', input: 28424, output: 2792, cached: 30298, reasoning: 1742, cost: 0.042, costBasis: 'agent-reported', source: 'acp' });
      expect(usage.unreported).toBeUndefined(); expect(Object.values(usage.days!)).toEqual([{ tokens: 28424 + 2792, cost: null }]);
      expect(published.at(-1)).toMatchObject({ runId: chat.runId, cost: 0.042 });
      // Not a run of a custom agent (or one that ended): nothing is added.
      await telemetry.end(chat.runId); telemetry.addAgentUsage(chat.runId, { tokens: turn }); expect(telemetry.runUsage(chat.runId)!.input).toBe(28424);
    } finally { telemetry.close(); }
  });
  it('Hermes Agent’s runs are engine hermes, priced from Trace’s rates by the model the session reports (docs/hermes.md)', () => {
    const { root, home } = setup(); const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const quiet = { runId: randomUUID(), sessionId: 'a', cwd: '/project' }; telemetry.startCustom(quiet, 'Agent default', 'Hermes Agent', 'hermes');
      expect(telemetry.runUsage(quiet.runId)).toMatchObject({ engine: 'hermes', unreported: true, cost: null, costBasis: 'unpriced' });
      const chat = { runId: randomUUID(), sessionId: 'b', cwd: '/project' }; telemetry.startCustom(chat, 'Agent default', 'Hermes Agent', 'hermes');
      const turn = { input: 1000, output: 100, cached: 10000, cacheWrite: 0, reasoning: 20 };
      // Hermes said it is on GPT-5.5 through Nous Portal: priced at GPT-5.5's published rate (5 / 30 / 0.5 per million).
      telemetry.addAgentUsage(chat.runId, { tokens: turn, model: 'nous:openai/gpt-5.5' });
      const usage = telemetry.runUsage(chat.runId)!;
      expect(usage).toMatchObject({ engine: 'hermes', model: 'nous:openai/gpt-5.5', input: 1000, output: 100, cached: 10000, source: 'acp', costBasis: 'configured-model-rates', confidence: 'reported' });
      expect(usage.cost).toBeCloseTo((1000 * 5 + 100 * 30 + 10000 * 0.5) / 1e6, 9); expect(usage.models).toEqual([{ model: 'nous:openai/gpt-5.5', input: 1000, output: 100, cached: 10000, cacheWrite: 0 }]);
      // A model Trace has no price for leaves the run unpriced, never guessed.
      telemetry.addAgentUsage(chat.runId, { tokens: turn, model: 'nous:upstage/solar-mini-4-5:free' });
      expect(telemetry.runUsage(chat.runId)).toMatchObject({ cost: null, costBasis: 'unpriced' });
      // A suggested reply Trace asked on the free model (HERMES_SUGGEST_MODEL) costs nothing and leaves the run priced.
      const suggested = { runId: randomUUID(), sessionId: 'd', cwd: '/project' }; telemetry.startCustom(suggested, 'Agent default', 'Hermes Agent', 'hermes');
      telemetry.addAgentUsage(suggested.runId, { tokens: turn, model: 'nous:openai/gpt-5.5' });
      telemetry.addSuggestion(suggested.runId, 's1', { model: 'nous:upstage/solar-mini-4-5:free', input: 2000, output: 12, cached: 0, reasoning: null });
      const withSuggestion = telemetry.runUsage(suggested.runId)!;
      expect(withSuggestion).toMatchObject({ costBasis: 'configured-model-rates', input: 3000 }); expect(withSuggestion.cost).toBeCloseTo(usage.cost!, 9);
      expect(Object.values(withSuggestion.days!).every((day) => day.cost !== null)).toBe(true);
      // Another computer prices it the same (repriced, by the models it was synced with).
      const remote = repriced(withSuggestion, []); expect(remote).toMatchObject({ costBasis: 'configured-model-rates' }); expect(remote.cost).toBeCloseTo(usage.cost!, 9);
      // Another custom agent stays unpriced and out of the totals, as before.
      const other = { runId: randomUUID(), sessionId: 'c', cwd: '/project' }; telemetry.startCustom(other, 'gpt-5.5', 'Other', 'other');
      telemetry.addAgentUsage(other.runId, { tokens: turn, model: 'gpt-5.5' }); expect(telemetry.runUsage(other.runId)).toMatchObject({ engine: 'custom', cost: null, costBasis: 'unpriced' });
    } finally { telemetry.close(); }
  });
  it('count every run’s turns, not only the first run’s', () => {
    const { root, home } = setup(); const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const turn = { input: 100, output: 0, cached: 0, cacheWrite: 0, reasoning: null }; const a = { runId: randomUUID(), sessionId: 'a', cwd: '/project' }; const b = { runId: randomUUID(), sessionId: 'b', cwd: '/project' };
      telemetry.startCustom(a, 'm', 'ACP'); for (let i = 0; i < 2; i++) telemetry.addAgentUsage(a.runId, { tokens: turn });
      telemetry.startCustom(b, 'm', 'ACP'); for (let i = 0; i < 3; i++) telemetry.addAgentUsage(b.runId, { tokens: turn });
      expect(telemetry.runUsage(a.runId)!.input).toBe(200); expect(telemetry.runUsage(b.runId)!.input).toBe(300);
    } finally { telemetry.close(); }
  });
});

describe('what a chat used in a stretch of time (a bot’s runs)', () => {
  const base = new Date(2026, 11, 20, 12).getTime(); const at = (seconds: number) => new Date(base + seconds * 1000).toISOString();
  const open = (root: string, home: string, rates: { model: string; input: number; output: number; cacheRead: number; cacheWrite: number }[] = [{ model: 'm', input: 1, output: 10, cacheRead: 0.1, cacheWrite: 2 }]) => new TelemetryService(path.join(root, 'telemetry'), () => rates, () => {}, () => {}, home, path.join(root, 'codex'));
  const claudeRun = (sessionId = 's') => ({ runId: randomUUID(), sessionId, engine: 'claude' as const, cwd: '/project', pid: 1 });
  const total = (seconds: number, input: number, cached: number, output: number) => JSON.stringify({ timestamp: at(seconds), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } }) + '\n';
  const model = (name: string) => JSON.stringify({ timestamp: at(0), type: 'turn_context', payload: { model: name } }) + '\n';
  const between = (telemetry: TelemetryService, ...stretches: [number, number][]) => telemetry.usageBetween('s', stretches.map(([from, to]) => ({ from: base + from * 1000, to: base + to * 1000 })));
  const steps = (telemetry: TelemetryService) => Number((telemetry as unknown as { database: { prepare: (sql: string) => { get: () => { n: number } } } }).database.prepare('SELECT count(*) n FROM codex_steps').get().n);

  it('is Claude Code’s replies logged then, cache included, over a restart of the chat, and nobody else’s', async () => {
    vi.useFakeTimers({ now: base }); const { root, home, dir } = setup(); const telemetry = open(root, home); const first = claudeRun(); const second = claudeRun(); const other = claudeRun('other');
    const line = (id: string, seconds: number) => JSON.stringify({ type: 'assistant', timestamp: at(seconds), message: { id, model: 'm', usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50 } } }) + '\n';
    try {
      telemetry.start(first, claude); telemetry.start(other, claude); fs.writeFileSync(path.join(dir, `${other.runId}.jsonl`), line('elsewhere', 20));
      fs.writeFileSync(path.join(dir, `${first.runId}.jsonl`), line('before', 5) + line('one', 20)); telemetry.addSuggestion(first.runId, 'hint', { model: 'm', input: 999, output: 999, cached: 0, reasoning: null });
      vi.advanceTimersByTime(25_000); await telemetry.end(first.runId);
      telemetry.start(second, claude); fs.writeFileSync(path.join(dir, `${second.runId}.jsonl`), line('two', 30) + line('after', 50)); vi.advanceTimersByTime(750);
      const [spent, none] = between(telemetry, [10, 40], [60, 70]);
      expect(spent).toMatchObject({ input: 2300, output: 20 }); expect(spent!.costUsd).toBeCloseTo(2 * (100 + 100 + 100 + 100) / 1e6, 12); expect(none).toBeUndefined();
      // The suggestion was asked at the chat's start, and is no part of a turn.
      expect(between(telemetry, [-1, 4])).toEqual([undefined]);
      // The stretches meet: each reply is in one of them, in whatever order they are asked for.
      expect(between(telemetry, [30, 50], [5, 29.999]).map((used) => used?.output)).toEqual([20, 20]);
      // Lines that come late count by when they were logged.
      fs.appendFileSync(path.join(dir, `${second.runId}.jsonl`), line('late', 39)); vi.advanceTimersByTime(750); expect(between(telemetry, [10, 40])[0]).toMatchObject({ output: 30 });
      expect(telemetry.usageOf(['s', 'other', 'nobody'])).toEqual(new Map([['s', { input: 2300 + 2300 + 1150 + 999, output: 50 + 999, costUsd: expect.any(Number) }], ['other', { input: 1150, output: 10, costUsd: expect.any(Number) }]]));
    } finally { telemetry.close(); }
  });
  it('is what a Codex run’s total gained then: a report repeated counts once, and one that starts again lower never counts below nothing', async () => {
    vi.useFakeTimers({ now: base }); const { root, home } = setup(); const telemetry = open(root, home); const run = { runId: randomUUID(), sessionId: 's', engine: 'codex' as const, cwd: '/project', pid: 1 };
    const file = path.join(root, 'rollout.jsonl'); fs.writeFileSync(file, model('m') + total(-100, 5000, 4000, 500));
    try {
      // Resumed: what the thread had used before is not this run's.
      telemetry.setResumeSource(run.runId, file, 'codex', ''); telemetry.start(run, { engine: 'codex', model: '', reasoningEffort: null } as never);
      fs.appendFileSync(file, total(10, 6000, 4500, 600) + total(11, 6000, 4500, 600) + total(20, 7000, 5000, 650) + total(21, 7000, 5000, 650));
      // Compacted: the total starts again lower, then passes where it was.
      fs.appendFileSync(file, total(30, 200, 0, 10) + total(40, 7300, 5100, 700)); vi.advanceTimersByTime(750);
      const [one, two, lower, past] = between(telemetry, [10, 19], [20, 29], [30, 39], [40, 49]);
      // Codex's input has its cache in it: 1,000 of which 500 cached.
      expect(one).toMatchObject({ input: 1000, output: 100 }); expect(one!.costUsd).toBeCloseTo((500 + 50 + 1000) / 1e6, 12); expect(two).toMatchObject({ input: 1000, output: 50 }); expect(lower).toBeUndefined(); expect(past).toMatchObject({ input: 300, output: 50 });
      expect(telemetry.runUsage(run.runId)).toMatchObject({ input: 2300, output: 200, cached: 1100 }); expect(steps(telemetry)).toBe(3); await telemetry.end(run.runId);
    } finally { telemetry.close(); }
  });
  it('has a day’s own price, and none where a model has no known one or the agent says only its session’s', () => {
    vi.useFakeTimers({ now: base }); const { root, home, dir } = setup(); const telemetry = open(root, home); const run = claudeRun(); const custom = { runId: randomUUID(), sessionId: 'custom', cwd: '/project' };
    try {
      telemetry.start(run, claude); fs.writeFileSync(path.join(dir, `${run.runId}.jsonl`), reply('known', 100, 10, at(10)) + JSON.stringify({ type: 'assistant', timestamp: at(20), message: { id: 'unknown', model: 'nobody-lists-it', usage: { input_tokens: 5, output_tokens: 5 } } }) + '\n'); vi.advanceTimersByTime(750);
      expect(between(telemetry, [0, 15], [16, 30])).toEqual([{ input: 100, output: 10, costUsd: expect.any(Number) }, { input: 5, output: 5 }]); expect(between(telemetry, [0, 30])).toEqual([{ input: 105, output: 15 }]);
      expect(telemetry.dayCosts(['s'], '2026-12-20')).toEqual([{ day: '2026-12-20', cost: expect.any(Number) }, { day: '2026-12-20', cost: null }]); expect(telemetry.dayCosts(['s'], '2026-12-21')).toEqual([]);
      telemetry.startCustom(custom, 'm', 'ACP'); telemetry.addAgentUsage(custom.runId, { tokens: { input: 7, output: 3, cached: 0, cacheWrite: 0, reasoning: null } }); telemetry.addAgentUsage(custom.runId, { cost: 0.5 });
      expect(telemetry.usageBetween('custom', [{ from: base, to: Infinity }])).toEqual([{ input: 7, output: 3 }]); expect(telemetry.usageOf(['custom']).get('custom')).toEqual({ input: 7, output: 3, costUsd: 0.5 });
      // Hermes Agent is priced by the model its session reports. (A Gemini CLI bot runs only tasks: gemini-usage.test.ts.)
      const hermes = { runId: randomUUID(), sessionId: 'hermes', cwd: '/project' }; telemetry.startCustom(hermes, 'Agent default', 'Hermes Agent', 'hermes'); telemetry.addAgentUsage(hermes.runId, { tokens: { input: 1000, output: 100, cached: 0, cacheWrite: 0, reasoning: null }, model: 'm' });
      expect(telemetry.usageBetween('hermes', [{ from: base, to: Infinity }])[0]).toMatchObject({ input: 1000, costUsd: expect.closeTo(0.002, 9) });
      // Rates can change with the day (rateFor, `until`): a fresh run's own count is priced by its day too.
      expect(telemetry.price('codex', 'm', { input: 1000, output: 100, cached: 400 }, new Date(base))).toBeCloseTo((600 + 40 + 1000) / 1e6, 12); expect(telemetry.price('codex', 'nobody-lists-it', { input: 1, output: 1, cached: 0 }, new Date(base))).toBeNull();
    } finally { telemetry.close(); }
  });
  it('splits a turn over midnight between the two days', () => {
    const midnight = new Date(2026, 11, 21).getTime(); vi.useFakeTimers({ now: midnight - 60_000 }); const { root, home, dir } = setup(); const telemetry = open(root, home); const run = claudeRun();
    try {
      telemetry.start(run, claude); fs.writeFileSync(path.join(dir, `${run.runId}.jsonl`), reply('before', 0, 100, new Date(midnight - 1).toISOString()) + reply('after', 0, 200, new Date(midnight).toISOString())); vi.advanceTimersByTime(750);
      expect(telemetry.usageBetween('s', [{ from: midnight - 60_000, to: midnight + 60_000 }])[0]).toMatchObject({ output: 300 });
      expect(telemetry.dayCosts(['s'], '2026-12-20').map(({ day, cost }) => [day, Math.round(cost! * 1e6)])).toEqual([['2026-12-20', 1000], ['2026-12-21', 2000]]); expect(telemetry.dayCosts(['s'], '2026-12-21').map(({ day }) => day)).toEqual(['2026-12-21']);
    } finally { telemetry.close(); }
  });
  it('has the last line of a run a restart ended just before midnight, written just after it, in the new day', async () => {
    const midnight = new Date(2026, 11, 21).getTime(); vi.useFakeTimers({ now: midnight - 3_600_000 }); const { root, home, dir } = setup(); const telemetry = open(root, home); const old = claudeRun(); const next = claudeRun();
    try {
      telemetry.start(old, claude); vi.setSystemTime(midnight - 30_000); telemetry.start(next, claude);
      fs.writeFileSync(path.join(dir, `${old.runId}.jsonl`), reply('last', 0, 100, new Date(midnight + 5_000).toISOString())); vi.setSystemTime(midnight + 6_000); await telemetry.end(old.runId);
      expect(telemetry.dayCosts(['s'], '2026-12-21')).toEqual([{ day: '2026-12-21', cost: expect.closeTo(0.001, 9) }]);
    } finally { telemetry.close(); }
  });
  it('removes a Codex run’s steps with the run, after 366 days', () => {
    vi.useFakeTimers({ now: base }); const { root, home } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'codex' as const, cwd: '/project', pid: 1 }; const file = path.join(root, 'rollout.jsonl'); fs.writeFileSync(file, '');
    const first = open(root, home); try { first.setResumeSource(run.runId, file, 'codex', ''); first.start(run, { engine: 'codex', model: '', reasoningEffort: null } as never); fs.appendFileSync(file, model('m') + total(5, 10, 0, 1)); vi.advanceTimersByTime(750); expect(steps(first)).toBe(1); } finally { first.close(); }
    vi.setSystemTime(base + 365 * 86400000); const kept = open(root, home); expect(steps(kept)).toBe(1); kept.close();
    vi.setSystemTime(base + 367 * 86400000); const gone = open(root, home); expect(steps(gone)).toBe(0); gone.close();
  });
  it('reads 200 runs of 20,000 replies in one go', () => {
    vi.useFakeTimers({ now: base }); const { root, home, dir } = setup(); const telemetry = open(root, home); const run = claudeRun();
    try {
      telemetry.start(run, claude); fs.writeFileSync(path.join(dir, `${run.runId}.jsonl`), Array.from({ length: 20_000 }, (_, index) => reply(`r${index}`, 10, 1, at(index))).join('')); vi.advanceTimersByTime(30_000); expect(telemetry.runUsage(run.runId)!.eventCount).toBe(20_000);
      const prepare = vi.spyOn((telemetry as unknown as { database: { prepare: (sql: string) => unknown } }).database, 'prepare');
      const spent = between(telemetry, ...Array.from({ length: 200 }, (_, index) => [index * 100, index * 100 + 99] as [number, number]));
      // Three queries however many runs there are; no time limit, which a busy computer would fail.
      expect(spent).toHaveLength(200); expect(spent.every((used) => used?.input === 1000 && used.output === 100)).toBe(true); expect(prepare).toHaveBeenCalledTimes(3);
    } finally { telemetry.close(); }
  });
});

describe('run totals', () => {
  it('follow new usage and changed rates without reading every row again', () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    let rates = [{ model: 'm', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }];
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => rates, () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const file = path.join(dir, run.runId + '.jsonl'); fs.writeFileSync(file, reply('a', 100, 10)); telemetry.start(run, claude); vi.advanceTimersByTime(750);
      expect(telemetry.list()[0]).toMatchObject({ input: 100, output: 10, eventCount: 1 }); expect(telemetry.list()[0].cost).toBeCloseTo(0.00011);
      // The run's rows are read again only after it gains usage, not on every list.
      const prepare = vi.spyOn((telemetry as unknown as { database: { prepare: (sql: string) => unknown } }).database, 'prepare'); const rowReads = () => prepare.mock.calls.filter(([sql]) => sql.startsWith('SELECT snapshot FROM usage u')).length;
      telemetry.list(); telemetry.list(); expect(rowReads()).toBe(0);
      fs.appendFileSync(file, reply('b', 1, 1)); vi.advanceTimersByTime(750);
      expect(telemetry.list()[0]).toMatchObject({ input: 101, output: 11, eventCount: 2 }); telemetry.list(); expect(rowReads()).toBe(1);
      rates = [{ ...rates[0], input: 2 }]; expect(telemetry.list()[0].cost).toBeCloseTo(0.000213); expect(rowReads()).toBe(1);
    } finally { telemetry.close(); }
  });
  it('commit each read without a disk flush per commit, and the backfill in one commit', () => {
    const { root, home } = setup(); const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const database = (telemetry as unknown as { database: { prepare: (sql: string) => { get: () => Record<string, unknown> }; exec: (sql: string) => void } }).database;
      // 1 is NORMAL (2, FULL, was the default): with WAL the database stays whole after a crash.
      expect(database.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 1 });
      const exec = vi.spyOn(database, 'exec'); telemetry.backfillDays([home]); expect(exec.mock.calls.map(([sql]) => sql)).toEqual(['BEGIN', 'COMMIT']);
    } finally { telemetry.close(); }
  });
  it('read again what a failed write did not record', () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const database = (telemetry as unknown as { database: { exec: (sql: string) => void } }).database; const exec = database.exec.bind(database); let failed = false;
      vi.spyOn(database, 'exec').mockImplementation((sql: string) => { if (sql === 'COMMIT' && !failed) { failed = true; throw new Error('disk I/O error'); } return exec(sql); });
      fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), reply('a', 100, 10)); telemetry.start(run, claude);
      expect(failed).toBe(true); expect(telemetry.runUsage(run.runId)).toBeNull();
      vi.advanceTimersByTime(750); expect(telemetry.runUsage(run.runId)).toMatchObject({ input: 100, output: 10, eventCount: 1 });
    } finally { telemetry.close(); }
  });
});

describe('Codex runs', () => {
  const codexRun = () => ({ runId: randomUUID(), sessionId: 's', engine: 'codex' as const, cwd: '/project', pid: 1 });
  const codex = { engine: 'codex' as const, model: '', reasoningEffort: null };
  it('count only what a resumed conversation gains, though its last total is far back in the rollout', async () => {
    vi.useFakeTimers(); const { root, home } = setup(); const run = codexRun();
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const file = path.join(root, 'rollout.jsonl'); const output = (JSON.stringify({ type: 'response_item', payload: { output: 'x'.repeat(1000) } }) + '\n').repeat(400);
      fs.writeFileSync(file, codexTotal(1000, 100) + output);
      telemetry.setResumeSource(run.runId, file, 'codex', ''); telemetry.start(run, codex as never);
      fs.appendFileSync(file, codexTotal(1500, 150)); vi.advanceTimersByTime(750); await telemetry.end(run.runId);
      expect(telemetry.runUsage(run.runId)).toMatchObject({ input: 500, output: 50 });
    } finally { telemetry.close(); }
  });
  it('count only what a resumed conversation gains when Codex had compressed its rollout (.jsonl.zst)', async () => {
    vi.useFakeTimers(); const { root, home } = setup(); const run = codexRun();
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const plain = path.join(root, 'rollout.jsonl'); const lines = JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }) + '\n' + codexTotal(1000, 100);
      fs.writeFileSync(`${plain}.zst`, zlib.zstdCompressSync(Buffer.from(lines)));
      telemetry.setResumeSource(run.runId, `${plain}.zst`, 'codex', ''); telemetry.start(run, codex as never);
      // The thread written to again as a .jsonl under the rollout's own name, its earlier lines included.
      fs.writeFileSync(plain, lines + codexTotal(1500, 150)); vi.advanceTimersByTime(750); await telemetry.end(run.runId);
      expect(telemetry.runUsage(run.runId)).toMatchObject({ input: 500, output: 50, model: 'gpt-6.2-sol' });
    } finally { telemetry.close(); }
  });
  it('count only what a side chat\'s copy (thread/fork) adds, beside the chat in the same folder, each found by the thread it names', async () => {
    // As codex-cli 0.171 wrote them (2026-12-06): the copy's rollout holds none of the thread's lines, but its running total
    // goes on from the thread's; each report's `last` is that request's own.
    const usage = (input: number, cached: number, output: number) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output });
    const count = (total: object, last: object) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last, model_context_window: 258400 } } }) + '\n';
    const meta = (id: string) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'session_meta', payload: { id, timestamp: new Date().toISOString(), cwd: '/project' } }) + '\n';
    vi.useFakeTimers(); const { root, home } = setup(); const main = { ...codexRun(), sessionId: 'main' }; const side = { ...codexRun(), sessionId: 'side-1' };
    const thread = randomUUID(); const copy = randomUUID(); const now = new Date();
    const folder = path.join(root, 'codex', 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')); fs.mkdirSync(folder, { recursive: true });
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      telemetry.start(main, { ...codex, chat: true } as never); telemetry.setCodexThread(main.runId, thread);
      fs.writeFileSync(path.join(folder, `rollout-a-${thread}.jsonl`), meta(thread) + count(usage(29935, 13952, 5), usage(29935, 13952, 5)));
      vi.advanceTimersByTime(750);
      telemetry.start(side, { ...codex, chat: true, forkOf: thread } as never); telemetry.setCodexThread(side.runId, copy);
      fs.writeFileSync(path.join(folder, `rollout-b-${copy}.jsonl`), meta(copy) + count(usage(59902, 27904, 46), usage(29967, 13952, 41)) + count(usage(89955, 57728, 51), usage(30053, 29824, 5)));
      vi.advanceTimersByTime(750); await telemetry.end(side.runId); await telemetry.end(main.runId);
      expect(telemetry.runUsage(side.runId)).toMatchObject({ input: 60020, cached: 43776, output: 46, conversationId: copy, context: { used: 30058, limit: 258400 } });
      expect(telemetry.runUsage(main.runId)).toMatchObject({ input: 29935, cached: 13952, output: 5, conversationId: thread });
    } finally { telemetry.close(); }
  });
  it('take a copy\'s whole first total as the thread\'s when its first report does not say what the request used, never counting the thread twice', async () => {
    vi.useFakeTimers(); const { root, home } = setup(); const side = codexRun(); const copy = randomUUID(); const now = new Date();
    const folder = path.join(root, 'codex', 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')); fs.mkdirSync(folder, { recursive: true });
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      telemetry.start(side, { ...codex, chat: true, forkOf: randomUUID() } as never); telemetry.setCodexThread(side.runId, copy);
      fs.writeFileSync(path.join(folder, `rollout-${copy}.jsonl`), codexTotal(1000, 100) + codexTotal(1300, 120));
      vi.advanceTimersByTime(750); await telemetry.end(side.runId);
      expect(telemetry.runUsage(side.runId)).toMatchObject({ input: 300, output: 20 });
    } finally { telemetry.close(); }
  });
  it('look for a rollout they cannot tell apart less often after the first minute', () => {
    vi.useFakeTimers(); const { root, home } = setup(); const a = codexRun(); const b = { ...codexRun(), cwd: a.cwd };
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      const logDir = path.join(root, 'telemetry', a.runId); fs.mkdirSync(logDir, { recursive: true });
      const readdir = vi.spyOn(fs, 'readdirSync'); const looks = () => readdir.mock.calls.filter(([folder]) => folder === logDir).length;
      telemetry.start(a, codex as never); telemetry.start(b, codex as never);
      vi.advanceTimersByTime(60000); const first = looks(); expect(first).toBeGreaterThan(70);
      vi.advanceTimersByTime(60000); expect(looks() - first).toBeLessThanOrEqual(13);
    } finally { telemetry.close(); }
  });
  it('end incomplete, not as zero tokens, when their rollouts are never told apart; a run that wrote none is not', async () => {
    vi.useFakeTimers(); const { root, home } = setup(); const a = codexRun(); const b = { ...codexRun(), cwd: a.cwd }; const quiet = { ...codexRun(), cwd: '/elsewhere' }; const now = new Date();
    const folder = path.join(root, 'codex', 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')); fs.mkdirSync(folder, { recursive: true });
    const meta = (id: string) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'session_meta', payload: { id, timestamp: new Date().toISOString(), cwd: a.cwd } }) + '\n';
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try {
      telemetry.start(a, codex as never); telemetry.start(b, codex as never); telemetry.start(quiet, codex as never);
      for (const id of [randomUUID(), randomUUID()]) fs.writeFileSync(path.join(folder, `rollout-${id}.jsonl`), meta(id) + codexTotal(1000, 100));
      vi.advanceTimersByTime(750); await telemetry.end(a.runId); await telemetry.end(b.runId); await telemetry.end(quiet.runId);
      expect(telemetry.runUsage(a.runId)).toMatchObject({ input: 0, incomplete: true }); expect(telemetry.runUsage(b.runId)).toMatchObject({ incomplete: true });
      // Nothing read: its cost is unknown, not $0.00.
      expect(telemetry.runUsage(a.runId)).toMatchObject({ cost: null, costBasis: 'unpriced' });
      // Synced to another computer, it is priced there by its rates: still unknown, even with a rate for its model.
      const synced = telemetry.runUsage(a.runId)!; expect(repriced(synced, [{ model: synced.model, input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }])).toMatchObject({ cost: null, costBasis: 'unpriced' });
      // An incomplete record from a Trace before eventCount, with tokens: priced by them.
      const older = { ...synced, eventCount: undefined, input: 1_000_000, output: 0, cached: 0, cacheWrite: 0 };
      expect(repriced(older, [{ model: synced.model, input: 2, output: 1, cacheRead: 1, cacheWrite: 1 }])).toMatchObject({ cost: 2, costBasis: 'configured-model-rates' });
      expect(telemetry.runUsage(quiet.runId)?.incomplete).toBeUndefined();
    } finally { telemetry.close(); }
  });
  it('leave no log folder behind after a restart', async () => {
    const { root, home } = setup(); const telemetryRoot = path.join(root, 'telemetry'); const left = path.join(telemetryRoot, randomUUID()); fs.mkdirSync(left, { recursive: true }); fs.writeFileSync(path.join(left, 'codex-tui.log'), 'x');
    const other = path.join(telemetryRoot, 'keep'); fs.mkdirSync(other);
    const telemetry = new TelemetryService(telemetryRoot, () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    try { await vi.waitFor(() => expect(fs.existsSync(left)).toBe(false)); expect(fs.existsSync(other)).toBe(true); expect(fs.existsSync(path.join(telemetryRoot, 'usage.db'))).toBe(true); }
    finally { telemetry.close(); }
  });
});
describe('the stall record', () => {
  it('names each 750 ms read of a log telemetry-poll', async () => {
    vi.useFakeTimers(); const { root, home, dir } = setup(); const run = { runId: randomUUID(), sessionId: 's', engine: 'claude' as const, cwd: '/project', pid: 1 };
    const telemetry = new TelemetryService(path.join(root, 'telemetry'), () => [], () => {}, () => {}, home, path.join(root, 'codex'));
    const timed = vi.spyOn(mainStalls, 'timed');
    try {
      fs.writeFileSync(path.join(dir, run.runId + '.jsonl'), reply('main', 1, 1));
      telemetry.start(run, claude); expect(timed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(750); expect(timed).toHaveBeenCalledWith('telemetry-poll', expect.any(Function));
      await telemetry.end(run.runId);
    } finally { telemetry.close(); }
  });
});
