import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DayUsage } from './day-usage';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const now = new Date(2026, 10, 2, 15, 0); const earlier = new Date(2026, 10, 1, 22, 0);
const reply = (id: string, at: Date, input: number, output: number, cached = 0) => JSON.stringify({ type: 'assistant', timestamp: at.toISOString(), message: { id, model: 'claude-opus', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cached } } }) + '\n';
const total = (at: Date, input: number, cached: number, output: number) => JSON.stringify({ type: 'event_msg', timestamp: at.toISOString(), payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } }) + '\n';
function homes() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-day-')); roots.push(root);
  const claude = path.join(root, 'claude'); const project = path.join(claude, 'projects', 'C--work'); fs.mkdirSync(path.join(project, 'conv', 'subagents'), { recursive: true });
  const codex = path.join(root, 'codex'); const sessions = path.join(codex, 'sessions', '2026', '11', '01'); fs.mkdirSync(sessions, { recursive: true });
  return { claude, project, codex, sessions };
}

describe("today's usage from the CLIs' own logs", () => {
  it('adds GPT-6.3 Astra to Today as usage grows, pricing cached input only once', async () => {
    const { codex, sessions } = homes();
    const file = path.join(sessions, 'rollout-astra.jsonl');
    fs.writeFileSync(file, JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }) + '\n' + total(now, 1000000, 750000, 50000));
    const usage = new DayUsage(() => [{ engine: 'codex', root: codex }], () => [], () => now);
    await usage.refresh();
    expect(usage.totals()).toMatchObject({ codex: 300000, cost: 4.30 });
    fs.appendFileSync(file, total(now, 1100000, 790000, 60000));
    await usage.refresh();
    expect(usage.totals().codex).toBe(370000);
    expect(usage.totals().cost).toBeCloseTo(5.196, 6);
  });
  it('counts Claude replies once, on the day they were written, with subagents, and Codex by what its total gained today', async () => {
    const { claude, project, codex, sessions } = homes();
    // Yesterday's reply, today's replies (one written twice, as Claude Code does for a reply with several parts), a subagent's.
    fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('old', earlier, 500, 500) + reply('a', now, 10, 100, 9000) + reply('a', now, 10, 100, 9000) + reply('b', now, 5, 50));
    fs.writeFileSync(path.join(project, 'conv', 'subagents', 'agent-x1.jsonl'), reply('s', now, 1, 2));
    // A resumed conversation's copy of an earlier reply does not count again.
    fs.writeFileSync(path.join(project, 'other.jsonl'), reply('a', now, 10, 100));
    // A Codex session from yesterday that went on today: 1,000 new input (300 of it cached) and 40 output today.
    fs.writeFileSync(path.join(sessions, 'rollout-1.jsonl'), JSON.stringify({ type: 'turn_context', payload: { model: 'a-model-with-no-price' } }) + '\n' + total(earlier, 2000, 1000, 100) + total(now, 3000, 1300, 140));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }, { engine: 'codex', root: codex }], () => [{ model: 'claude-opus', input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }], () => now);
    await usage.refresh(); expect(usage.totals()).toEqual({ day: '2026-11-02', claude: 168, codex: 740, cost: 168 / 1000000, complete: true });
    // More is written: only that is read.
    fs.appendFileSync(path.join(project, 'conv.jsonl'), reply('c', now, 2, 2)); fs.appendFileSync(path.join(sessions, 'rollout-1.jsonl'), total(now, 3100, 1300, 150));
    await usage.refresh(); expect(usage.totals()).toMatchObject({ claude: 172, codex: 850 });
  });
  it('prices cache writes a subagent keeps for five minutes at their own rate, also after a restart', async () => {
    const { claude, project } = homes(); const saved = path.join(claude, 'day-usage.json');
    const line = (id: string, short: number, long: number) => JSON.stringify({ type: 'assistant', timestamp: now.toISOString(), message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: short + long, cache_creation: { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: long } } } }) + '\n';
    fs.writeFileSync(path.join(project, 'conv.jsonl'), line('own', 0, 1e6)); const agent = path.join(project, 'conv', 'subagents', 'agent-x.jsonl'); fs.writeFileSync(agent, line('sub', 1e6, 0));
    const make = () => new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now, saved); const first = make(); await first.refresh();
    expect(first.totals().claude).toBe(2e6); expect(first.totals().cost).toBeCloseTo(13); await first.save();
    // The same reply again adds nothing; a new one adds its $5.
    fs.appendFileSync(agent, line('sub', 1e6, 0) + line('sub-2', 1e6, 0)); const second = make(); await second.refresh(); expect(second.totals().claude).toBe(3e6); expect(second.totals().cost).toBeCloseTo(18);
  });
  it('starts over on a new day, and leaves out logs that did not change today', async () => {
    const { claude, project } = homes(); let clock = now;
    fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('a', now, 10, 10));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => clock);
    await usage.refresh(); expect(usage.totals().claude).toBe(20);
    clock = new Date(2026, 10, 3, 9, 0); expect(usage.totals()).toMatchObject({ day: '2026-11-03', claude: 0 });
  });
  it('counts the agents a workflow started, which Claude Code writes two folders further down, and not its other files', async () => {
    const { claude, project } = homes(); const run = path.join(project, 'conv', 'subagents', 'workflows', 'run-1'); fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('main', now, 1, 1));
    fs.writeFileSync(path.join(run, 'agent-w1.jsonl'), reply('w1', now, 10, 100)); fs.writeFileSync(path.join(run, 'journal.jsonl'), reply('journal', now, 5000, 5000));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now);
    await usage.refresh(); expect(usage.totals().claude).toBe(112);
  });
  it('answers at once from what was read, and says it is not complete while a read runs', async () => {
    const { claude, project } = homes(); fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('a', now, 10, 10));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now);
    expect(usage.totals()).toMatchObject({ claude: 0, complete: false });
    await usage.refresh(); expect(usage.totals()).toMatchObject({ claude: 20, complete: true });
  });
  it('saves where it read to, so the next start reads only what the logs gained', async () => {
    const { claude, project, codex, sessions } = homes(); const saved = path.join(path.dirname(claude), 'storage', 'day-usage.json');
    fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('a', now, 10, 100)); fs.writeFileSync(path.join(sessions, 'rollout-1.jsonl'), total(earlier, 2000, 1000, 100) + total(now, 3000, 1300, 140));
    const sources = () => [{ engine: 'claude' as const, root: claude }, { engine: 'codex' as const, root: codex }];
    const first = new DayUsage(sources, () => [], () => now, saved); await first.refresh(); expect(first.totals()).toMatchObject({ claude: 110, codex: 740 });
    expect(JSON.parse(fs.readFileSync(saved, 'utf8')).version).toBe(1);
    // Trace starts again: nothing changed, so no log is opened, and the totals are as they were.
    const open = vi.spyOn(fs.promises, 'open'); const second = new DayUsage(sources, () => [], () => now, saved); await second.refresh();
    expect(open).not.toHaveBeenCalled(); expect(second.totals()).toMatchObject({ claude: 110, codex: 740 });
    // What the logs gained is read, once (a reply seen before the restart is not counted again).
    fs.appendFileSync(path.join(project, 'conv.jsonl'), reply('a', now, 10, 100) + reply('b', now, 1, 1)); fs.appendFileSync(path.join(sessions, 'rollout-1.jsonl'), total(now, 3100, 1300, 150));
    await second.refresh(); expect(second.totals()).toMatchObject({ claude: 112, codex: 850 });
  });
  it('reads the logs again when what was saved is unreadable', async () => {
    const { claude, project } = homes(); const saved = path.join(path.dirname(claude), 'day-usage.json'); fs.writeFileSync(saved, '{"version":1,"files":{"x":{"offset":-4}}');
    fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('a', now, 10, 10));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now, saved); await usage.refresh();
    expect(usage.totals().claude).toBe(20);
    fs.writeFileSync(saved, JSON.stringify({ version: 1, files: { [path.join(project, 'conv.jsonl')]: { offset: 'x', model: 'm', total: [0, 0, 0, 0] } }, used: {}, seen: {} }));
    const again = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now, saved); await again.refresh(); expect(again.totals().claude).toBe(20);
  });
  it('does not count a Codex session again when its log is rewritten shorter', async () => {
    const { codex, sessions } = homes(); const file = path.join(sessions, 'rollout-1.jsonl');
    fs.writeFileSync(file, total(now, 1000, 0, 100) + total(now, 2000, 0, 200));
    const usage = new DayUsage(() => [{ engine: 'codex', root: codex }], () => [], () => now); await usage.refresh(); expect(usage.totals().codex).toBe(2200);
    fs.writeFileSync(file, total(now, 2000, 0, 200)); await usage.refresh(); expect(usage.totals().codex).toBe(2200);
  });
  it('does not count a Codex session again when its log is missing from one listing, also after a restart', async () => {
    const { codex, sessions } = homes(); const file = path.join(sessions, 'rollout-1.jsonl'); const away = path.join(path.dirname(codex), 'away.jsonl'); const saved = path.join(path.dirname(codex), 'day-usage.json');
    fs.writeFileSync(file, total(now, 1000, 0, 100) + total(now, 2000, 0, 200));
    const sources = () => [{ engine: 'codex' as const, root: codex }];
    const usage = new DayUsage(sources, () => [], () => now, saved); await usage.refresh(); expect(usage.totals().codex).toBe(2200);
    fs.renameSync(file, away); await usage.refresh(); expect(usage.totals().codex).toBe(2200); await usage.save();
    fs.renameSync(away, file); await usage.refresh(); expect(usage.totals().codex).toBe(2200);
    // Saved while it was missing, and read again after a restart.
    fs.renameSync(file, away); const restarted = new DayUsage(sources, () => [], () => now, saved); await restarted.refresh(); await restarted.save();
    fs.renameSync(away, file); const again = new DayUsage(sources, () => [], () => now, saved); await again.refresh(); expect(again.totals().codex).toBe(2200);
  });
  it('keeps the largest copy of a Claude reply, as a run\'s count does, also across a start and from an older saved file', async () => {
    const { claude, project } = homes(); const saved = path.join(path.dirname(claude), 'day-usage.json'); const file = path.join(project, 'conv.jsonl');
    // Claude Code writes a reply once per part as it streams: the first copy's output is what was there then.
    fs.writeFileSync(file, reply('a', now, 3, 1, 9000) + reply('a', now, 3, 26, 9000));
    const make = () => new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now, saved);
    const usage = make(); await usage.refresh(); expect(usage.totals().claude).toBe(29); await usage.save();
    // A later copy with more, read after a start, adds only what it has more; a smaller one adds nothing.
    fs.appendFileSync(file, reply('a', now, 3, 40, 9000) + reply('a', now, 3, 2, 9000));
    const again = make(); await again.refresh(); expect(again.totals().claude).toBe(43);
    expect(again.days().days['2026-11-02'].claude).toMatchObject({ input: 3, output: 40, cached: 9000 });
    // An id saved before the counted tokens were kept stays counted as it was.
    const old = JSON.parse(fs.readFileSync(saved, 'utf8')); expect(old.seen['2026-11-02'][0]).toEqual(['a', 'claude-opus', 3, 40, 9000, 0]);
    await again.save(); const written = JSON.parse(fs.readFileSync(saved, 'utf8')); written.seen['2026-11-02'] = ['a']; fs.writeFileSync(saved, JSON.stringify(written));
    fs.appendFileSync(file, reply('a', now, 3, 90, 9000)); const legacy = make(); await legacy.refresh(); expect(legacy.totals().claude).toBe(43);
  });
  it('reads rollouts Codex compressed (.jsonl.zst), without counting one again once it is compressed, also after a restart', async () => {
    const { codex, sessions } = homes(); const saved = path.join(path.dirname(codex), 'day-usage.json'); const sources = () => [{ engine: 'codex' as const, root: codex }];
    // As codex-cli 0.174 writes them: a session_meta line first, then turn_context and token_count events.
    const meta = JSON.stringify({ timestamp: earlier.toISOString(), type: 'session_meta', payload: { id: '01a20440-4ea4-7d00-b793-aeb07a845d01', timestamp: earlier.toISOString(), cwd: '/work', originator: 'codex_cli_rs', cli_version: '0.174.0', source: 'cli', base_instructions: { text: 'synthetic' } } }) + '\n';
    const lines = meta + JSON.stringify({ type: 'turn_context', payload: { model: 'a-model-with-no-price' } }) + '\n' + total(now, 1000, 400, 100);
    // An older rollout, already compressed: 600 new input and 100 output today.
    fs.writeFileSync(path.join(sessions, 'rollout-old.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(lines)));
    // A rollout read as .jsonl, then compressed by Codex with what it gained since: only that gain counts.
    const plain = path.join(sessions, 'rollout-new.jsonl'); fs.writeFileSync(plain, lines);
    const usage = new DayUsage(sources, () => [], () => now, saved); await usage.refresh(); expect(usage.totals().codex).toBe(1400);
    fs.writeFileSync(`${plain}.zst`, zlib.zstdCompressSync(Buffer.from(lines + total(now, 1500, 400, 150)))); fs.rmSync(plain);
    await usage.refresh(); expect(usage.totals().codex).toBe(1950); await usage.save();
    // A start does not decompress them again, and still counts them once.
    const read = vi.spyOn(fs.promises, 'readFile'); const again = new DayUsage(sources, () => [], () => now, saved); await again.refresh();
    expect(read.mock.calls.filter(([file]) => String(file).endsWith('.zst'))).toEqual([]); expect(again.totals().codex).toBe(1950);
  });
  it('counts what an old Codex thread resumed today gains, in its date folder older than the window, once, also compressed and after a restart', async () => {
    const { codex } = homes(); const saved = path.join(path.dirname(codex), 'day-usage.json'); const sources = () => [{ engine: 'codex' as const, root: codex }];
    // Codex appends a resumed session to its first rollout: here one from 2026-08-01, 93 days before today.
    const folder = path.join(codex, 'sessions', '2026', '08', '01'); fs.mkdirSync(folder, { recursive: true }); const file = path.join(folder, 'rollout-old.jsonl');
    const started = new Date(2026, 7, 1, 10, 0); const lines = JSON.stringify({ type: 'turn_context', payload: { model: 'a-model-with-no-price' } }) + '\n' + total(started, 5000, 0, 500) + total(now, 6000, 250, 750);
    fs.writeFileSync(file, lines);
    // One in the same folder not written to since then is not opened.
    const idle = path.join(folder, 'rollout-idle.jsonl'); fs.writeFileSync(idle, total(started, 9000, 0, 900)); fs.utimesSync(idle, started, started);
    const open = vi.spyOn(fs.promises, 'open');
    const usage = new DayUsage(sources, () => [], () => now, saved); await usage.refresh();
    // Today: 1,000 input (250 of it cached) and 250 output; 2026-08-01 is outside the window.
    expect(usage.totals()).toMatchObject({ codex: 1000, complete: true }); expect(usage.days().days['2026-08-01']).toBeUndefined();
    expect(open.mock.calls.map(([name]) => String(name))).not.toContain(idle);
    await usage.refresh(); expect(usage.totals().codex).toBe(1000);
    fs.appendFileSync(file, total(now, 6500, 250, 800)); await usage.refresh(); expect(usage.totals().codex).toBe(1550);
    await usage.refresh(); expect(usage.totals().codex).toBe(1550);
    // Codex compresses it with what it gained since: only that gain counts.
    fs.writeFileSync(`${file}.zst`, zlib.zstdCompressSync(Buffer.from(lines + total(now, 6500, 250, 800) + total(now, 7000, 250, 900)))); fs.rmSync(file);
    await usage.refresh(); expect(usage.totals().codex).toBe(2150); await usage.refresh(); expect(usage.totals().codex).toBe(2150); await usage.save();
    const again = new DayUsage(sources, () => [], () => now, saved); await again.refresh(); expect(again.totals().codex).toBe(2150);
    // Another old thread resumed after that is found at the next look through the older folders (OLDER_EVERY), not at every read.
    fs.writeFileSync(path.join(folder, 'rollout-later.jsonl'), total(started, 100, 0, 10) + total(now, 200, 0, 20));
    await again.refresh(); expect(again.totals().codex).toBe(2150);
    (again as unknown as { olderAt: Map<string, number> }).olderAt.clear(); await again.refresh(); expect(again.totals().codex).toBe(2260);
  });
  it('looks through Codex date folders older than the window newest first, as the listing stops at its limit', async () => {
    const { codex } = homes(); for (const [year, month] of [['2025', '12'], ['2026', '07'], ['2026', '08']]) fs.mkdirSync(path.join(codex, 'sessions', year, month, '01'), { recursive: true });
    const readdir = vi.spyOn(fs.promises, 'readdir'); await new DayUsage(() => [{ engine: 'codex', root: codex }], () => [], () => now).refresh();
    const days = readdir.mock.calls.map(([folder]) => path.relative(path.join(codex, 'sessions'), String(folder)).split(path.sep)).filter((parts) => parts.length === 3 && parts.join('-') < '2026-09-04').map((parts) => parts.join('-'));
    expect(days).toEqual(['2026-08-01', '2026-07-01', '2025-12-01']);
  });
  it('keeps counting a Codex session whose date folder leaves the window while it goes on, without counting its earlier days again', async () => {
    const { codex } = homes(); let clock = now;
    const folder = path.join(codex, 'sessions', '2026', '09', '10'); fs.mkdirSync(folder, { recursive: true }); const file = path.join(folder, 'rollout-1.jsonl');
    fs.writeFileSync(file, total(new Date(2026, 9, 1, 12, 0), 2000, 0, 100));
    const usage = new DayUsage(() => [{ engine: 'codex', root: codex }], () => [], () => clock); await usage.refresh();
    expect(usage.days().days['2026-10-01'].codex).toMatchObject({ input: 2000, output: 100 });
    // Ten days on, 2026-09-10 is older than the window; the session goes on today.
    clock = new Date(2026, 10, 12, 9, 0); fs.appendFileSync(file, total(clock, 3000, 0, 150)); await usage.refresh();
    expect(usage.totals()).toMatchObject({ day: '2026-11-12', codex: 1050 }); expect(usage.days().days['2026-10-01'].codex).toMatchObject({ input: 2000, output: 100 });
    await usage.refresh(); expect(usage.totals().codex).toBe(1050);
  });
  it('counts a side chat\'s copy of a Codex thread (forked_from_id) from the thread\'s total, not from zero', async () => {
    const { codex, sessions } = homes();
    // As codex-cli 0.171 wrote a thread/fork (2026-12-06): the copy's running total goes on from the thread's, and each report's `last` is that request's own.
    const usage = (input: number, cached: number, output: number) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output });
    const report = (total: object, last?: object) => JSON.stringify({ timestamp: now.toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, ...(last ? { last_token_usage: last } : {}), model_context_window: 258400 } } }) + '\n';
    const meta = (id: string, forked?: string) => JSON.stringify({ timestamp: now.toISOString(), type: 'session_meta', payload: { id, timestamp: now.toISOString(), cwd: '/work', ...(forked ? { forked_from_id: forked } : {}) } }) + '\n';
    fs.writeFileSync(path.join(sessions, 'rollout-thread.jsonl'), meta('t') + report(usage(29935, 13952, 5), usage(29935, 13952, 5)));
    fs.writeFileSync(path.join(sessions, 'rollout-copy.jsonl'), meta('c', 't') + report(usage(59902, 27904, 46), usage(29967, 13952, 41)) + report(usage(89955, 57728, 51), usage(30053, 29824, 5)));
    // A copy whose first report says nothing of its own request: its whole first total is the thread's.
    fs.writeFileSync(path.join(sessions, 'rollout-copy-2.jsonl'), meta('d', 't') + report(usage(29935, 13952, 5)) + report(usage(30935, 13952, 15)));
    const usageNow = new DayUsage(() => [{ engine: 'codex', root: codex }], () => [], () => now); await usageNow.refresh();
    // Thread 15,983 + 5; copy (60,020 - 43,776) + 46; second copy 1,000 + 10.
    expect(usageNow.totals().codex).toBe(15983 + 5 + 16244 + 46 + 1010);
  });
  it('gives a caller that asks once current numbers, but does not wait for a long read', async () => {
    const { claude, project } = homes(); fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('a', now, 10, 10));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now); await usage.refresh();
    fs.appendFileSync(path.join(project, 'conv.jsonl'), reply('b', now, 1, 1)); (usage as unknown as { readAt: number }).readAt = 0;
    await usage.settled(); expect(usage.totals()).toMatchObject({ claude: 22, complete: true });
    (usage as unknown as { readAt: number }).readAt = 0; vi.spyOn(fs.promises, 'readdir').mockReturnValue(new Promise(() => {}) as never);
    const started = Date.now(); await usage.settled(50); expect(Date.now() - started).toBeLessThan(1000); expect(usage.totals()).toMatchObject({ claude: 22, complete: false });
  });
  it('leaves no temporary file behind when a save fails', async () => {
    const { claude, project } = homes(); const saved = path.join(path.dirname(claude), 'day-usage.json'); fs.writeFileSync(path.join(project, 'conv.jsonl'), reply('a', now, 10, 10));
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('Held by another program.'));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => now, saved); await usage.refresh();
    expect(fs.readdirSync(path.dirname(saved)).filter((name) => name.startsWith('day-usage'))).toEqual([]);
    await usage.save(); expect(fs.readdirSync(path.dirname(saved)).filter((name) => name.startsWith('day-usage'))).toEqual(['day-usage.json']);
  });
  it('keeps no more of a log in memory than its unfinished last line, and forgets replies older than the window', async () => {
    const { claude, project } = homes(); let clock = now;
    fs.writeFileSync(path.join(project, 'conv.jsonl'), (JSON.stringify({ type: 'user', message: { content: 'x'.repeat(1000) } }) + '\n').repeat(1500) + reply('a', now, 10, 10));
    const usage = new DayUsage(() => [{ engine: 'claude', root: claude }], () => [], () => clock); await usage.refresh();
    const inside = usage as unknown as { files: Map<string, { partial: Buffer }>; seen: Map<string, string> };
    for (const state of inside.files.values()) expect(state.partial.buffer.byteLength).toBeLessThan(64 * 1024);
    expect(inside.seen.size).toBe(1);
    clock = new Date(2027, 5, 1, 9, 0); await usage.refresh(); expect(inside.seen.size).toBe(0); expect(inside.files.size).toBe(0);
  });
});
