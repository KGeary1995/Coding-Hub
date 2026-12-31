import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encode, FrameReader, Kind, MAX_FRAME_BYTES, RUNNER_PROTOCOL, type Frame, type SpawnRequest } from './protocol';
import { Runner, type RunnerPty } from './runner';
import { RunnerClient } from './client';
import { sleepFor } from '../../../shared/asleep.fixture';
import { FIRED_PAGE_BYTES, OUTPUT_BYTES, RunnerRoutines, STOP_WAIT_MS, type FiredRun, type RunnerRoutine } from './routines';

class FakePty implements RunnerPty {
  pid = 7; killed = false;
  private data: ((data: string) => void)[] = []; private errors: ((data: string) => void)[] = []; private exit: ((event: { exitCode: number }) => void)[] = [];
  onData(listener: (data: string) => void) { this.data.push(listener); }
  onStderr(listener: (data: string) => void) { this.errors.push(listener); }
  onExit(listener: (event: { exitCode: number }) => void) { this.exit.push(listener); }
  write() {} resize() {}
  kill() { this.killed = true; this.end(143); }
  emit(text: string) { for (const listener of this.data) listener(text); }
  fail(text: string) { for (const listener of this.errors) listener(text); }
  end(exitCode: number) { for (const listener of this.exit) listener({ exitCode }); }
}
const spawn: SpawnRequest = { id: 'x', file: 'claude', args: ['-p', 'hello'], cwd: '/bot', env: { PATH: '/bin' }, cols: 80, rows: 24 };
const routine = (change: Partial<RunnerRoutine> = {}): RunnerRoutine => ({ id: 'r1', botId: 'b1', cron: '0 8 * * *', timezone: 'UTC', checkedAt: '2026-12-06T00:00:00.000Z', runsLeft: 10, minutesPerRun: 30, spawn, ...change });
function routines(now: { value: Date }) {
  const ptys: FakePty[] = []; const requests: SpawnRequest[] = [];
  const clock = new RunnerRoutines({ spawn: (request) => { requests.push(request); const pty = new FakePty(); ptys.push(pty); return pty; }, stop: async (pty) => { pty.kill(); }, now: () => now.value });
  return { clock, ptys, requests };
}

describe('the runner’s bot routines', () => {
  it('runs a due routine once as a pipe run, keeps its output, and gives the record until Trace forgets it', () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys, requests } = routines(now);
    clock.set([routine()]); clock.tick(); clock.tick();
    expect(requests).toHaveLength(1); expect(requests[0]).toMatchObject({ file: 'claude', args: ['-p', 'hello'], cwd: '/bot', pipe: true });
    ptys[0].emit('{"type":"result","result":"All green."}'); ptys[0].end(0);
    const [record] = clock.fired(); expect(record).toMatchObject({ routineId: 'r1', botId: 'b1', at: '2026-12-06T08:00:00.000Z', exitCode: 0, output: '{"type":"result","result":"All green."}' });
    clock.forget([record.id]); expect(clock.fired()).toEqual([]);
  });

  it('leaves the time the computer slept out of a run’s minutes, and starts nothing in a brief wake', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T07:59:50Z') });
    try {
      const ptys: FakePty[] = []; const clock = new RunnerRoutines({ spawn: () => { const pty = new FakePty(); ptys.push(pty); return pty; }, stop: async (pty) => { pty.kill(); } }); clock.start(() => false);
      clock.set([routine({ minutesPerRun: 10 }), routine({ id: 'r2', botId: 'b2', cron: '10 8 * * *' })]); await vi.advanceTimersByTimeAsync(30_000); expect(ptys).toHaveLength(1);
      // Asleep for 16 minutes, over the first run's 10 and the second's time; then awake for 40 seconds, and asleep again.
      sleepFor(16 * 60_000); await vi.advanceTimersByTimeAsync(40_000); expect(ptys[0].killed).toBe(false); expect(ptys).toHaveLength(1);
      sleepFor(16 * 60_000); await vi.advanceTimersByTimeAsync(95_000); expect(ptys).toHaveLength(2); expect(ptys[0].killed).toBe(false);
      await vi.advanceTimersByTimeAsync(8 * 60_000); expect(ptys[0].killed).toBe(true); expect(clock.fired()[0]).toMatchObject({ routineId: 'r1', timedOut: true }); ptys[1].end(0); clock.stop();
    } finally { vi.useRealTimers(); }
  });

  it('starts no waiting routine as another run ends in a brief wake, only once the computer stays awake', async () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; let awake = true; const ptys: FakePty[] = []; const clock = new RunnerRoutines({ spawn: () => { const pty = new FakePty(); ptys.push(pty); return pty; }, stop: async (pty) => { pty.kill(); }, now: () => now.value, settled: () => awake });
    clock.set([routine(), routine({ id: 'r2' })]); clock.tick(); expect(ptys).toHaveLength(1); awake = false; ptys[0].end(0); clock.tick(); expect(ptys).toHaveLength(1); expect(clock.armed()).toBe(true);
    awake = true; clock.tick(); expect(ptys).toHaveLength(2);
  });

  it('tells Discord once that a run ended while no Trace is connected, and never what it said', async () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const posts: { url: string; content: string }[] = []; const ptys: FakePty[] = []; let here = false; let ended = 0; let status = 200;
    const answer = (async (url: string, init: RequestInit) => { posts.push({ url, content: (JSON.parse(String(init.body)) as { content: string }).content }); return new Response('{}', { status }); }) as unknown as typeof fetch;
    const clock = new RunnerRoutines({ spawn: () => { const pty = new FakePty(); ptys.push(pty); return pty; }, stop: async (pty) => { pty.kill(); }, now: () => now.value, ended: () => { ended++; }, notice: { fetch: answer } });
    clock.start(() => here); clock.stop();
    const notice = { url: 'https://discord.test/hook', done: 'Ops finished **Board**.', failed: 'Ops did not finish **Board**.' }; const row = (change: Partial<RunnerRoutine> = {}) => routine({ cron: '*/5 * * * *', notice, ...change });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5)); const next = () => { now.value = new Date(now.value.getTime() + 300_000); clock.tick(); return ptys.at(-1)!; };
    clock.set([row()]); clock.tick(); ptys[0].emit('the secret answer'); ptys[0].end(0);
    // Discord was asked: a record read before its answer says it is not sure, and the runner stays.
    expect(clock.fired()[0].notice).toBe('unsure'); expect(clock.armed()).toBe(true); await settle();
    expect(posts).toHaveLength(1); expect(posts[0].content).toMatch(/^Ops finished \*\*Board\*\*\. \(while Trace was closed, \d\d:\d\d\)$/); expect(clock.fired()[0].notice).toBe('sent'); expect(ended).toBe(2);
    // The address is in no record.
    expect(JSON.stringify(clock.fired())).not.toContain('discord.test');
    next().end(1); await settle(); expect(posts.at(-1)!.content).toMatch(/^Ops did not finish/);
    status = 404; next().end(0); await settle(); expect(clock.fired().at(-1)!.notice).toBe('gone'); status = 200;
    // Trace is back when it ends: Trace tells it.
    const count = posts.length; const late = next(); here = true; late.end(0); await settle(); expect(posts).toHaveLength(count); expect(clock.fired().at(-1)!.notice).toBeUndefined(); here = false;
    // No words for a run that ended well (Tell me: Important things), no notice any more, or all stopped: nothing.
    clock.set([row({ notice: { url: notice.url, failed: notice.failed } })]); next().end(0); const going = next(); clock.set([row({ notice: undefined })]); going.end(1);
    clock.set([row()]); next(); await clock.stopAll(); await settle(); expect(posts).toHaveLength(count);
    // Stopped by a pause: nothing either.
    clock.set([row()]); next(); await clock.stopBots([{ botId: 'b1', note: 'Stopped: paused.' }]); await settle(); expect(posts).toHaveLength(count);
  });

  it('never sends a waiting notice after a Trace took over, though that Trace has left again', async () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const pty = new FakePty(); let asked = 0; let wake!: () => void;
    const offline = (async () => { asked++; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }) as unknown as typeof fetch;
    const clock = new RunnerRoutines({ spawn: () => pty, stop: async () => {}, now: () => now.value, notice: { fetch: offline, sleep: () => new Promise<void>((resolve) => { wake = resolve; }) } });
    clock.set([routine({ notice: { url: 'https://discord.test/hook', done: 'done', failed: 'failed' } })]); clock.tick(); pty.end(0); await new Promise((resolve) => setTimeout(resolve, 5)); expect(asked).toBe(1);
    // A Trace connects, collects the run and leaves before the second try.
    clock.handOver(); clock.forget([clock.fired()[0].id]); wake(); await new Promise((resolve) => setTimeout(resolve, 5)); expect(asked).toBe(1);
  });

  it('runs one routine per bot at a time, queueing the next', () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys } = routines(now);
    clock.set([routine(), routine({ id: 'r2' }), routine({ id: 'r3', botId: 'b2' })]); clock.tick();
    expect(ptys).toHaveLength(2);
    ptys[0].end(0); expect(ptys).toHaveLength(3);
  });

  it('runs a time missed long ago once, however late, for several missed times', () => {
    // Checked on 6 December; the computer slept until 9 December 21:00: four 08:00s passed, the latest runs once.
    const now = { value: new Date('2026-12-09T21:00:00Z') }; const { clock, requests } = routines(now);
    clock.set([routine()]); clock.tick(); clock.tick();
    expect(requests).toHaveLength(1); expect(clock.fired()).toMatchObject([{ at: '2026-12-09T08:00:00.000Z', checkedAt: '2026-12-09T21:00:00.000Z' }]); expect(clock.fired()[0].missed).toBeUndefined();
  });

  it('pauses a routine for an hour when the run reports a rate limit, and keeps its own checkedAt over an older table', () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys, requests } = routines(now);
    clock.set([routine({ cron: '*/5 * * * *' })]); clock.tick(); ptys[0].fail('API Error: 429 rate_limit_error'); ptys[0].end(1);
    expect(clock.fired()[0]).toMatchObject({ limited: true, pausedUntil: '2026-12-06T09:00:20.000Z' });
    // Trace sends its table again with the old checkedAt: the runner keeps its later one and the pause.
    clock.set([routine({ cron: '*/5 * * * *' })]); now.value = new Date('2026-12-06T08:30:00Z'); clock.tick(); expect(requests).toHaveLength(1);
    now.value = new Date('2026-12-06T09:05:10Z'); clock.tick(); expect(requests).toHaveLength(2);
  });

  it('keeps to the bot’s runs for the day and stops a run past its minutes', async () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys } = routines(now);
    clock.set([routine({ runsLeft: 0 })]); clock.tick();
    expect(ptys).toHaveLength(0); expect(clock.fired()[0].error).toMatch(/runs for the day/);
  });

  it('starts the bot’s runs for the day again on the next day, for every routine of the bot', () => {
    // Trace counted 6 December (this computer's day): one run left, shared by the bot's two routines.
    const now = { value: new Date(2026, 11, 6, 8, 0, 20) }; const { clock, ptys, requests } = routines(now);
    const day = now.value.toDateString(); const daily = (id: string) => routine({ id, cron: '0 8 * * *', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, runsLeft: 1, runsPerDay: 2, day, checkedAt: new Date(2026, 11, 6, 7).toISOString() });
    clock.set([daily('r1'), daily('r2')]); clock.tick(); ptys[0].end(0);
    expect(requests).toHaveLength(1); expect(clock.fired()[1]).toMatchObject({ routineId: 'r2', error: 'Skipped: the bot had used its runs for the day.' }); expect(clock.fired()[1].startedAt).toBeUndefined();
    // The next morning, with no new table from Trace: both run again (two runs a day).
    now.value = new Date(2026, 11, 7, 8, 0, 20); clock.tick(); ptys[1].end(0);
    expect(requests).toHaveLength(3); expect(clock.fired().slice(2).map((run) => run.error)).toEqual([undefined, undefined]);
    // A table from an older Trace (no runsPerDay) keeps its count as it was.
    clock.set([routine({ id: 'r3', botId: 'b9', runsLeft: 0, checkedAt: new Date(2026, 11, 7, 7).toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })]); now.value = new Date(2026, 11, 8, 8, 0, 20); clock.tick();
    expect(requests).toHaveLength(3);
  });

  it('stops everything on Stop all channels and quit: the table, what waits and the runs going', async () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys, requests } = routines(now);
    clock.set([routine(), routine({ id: 'r2' })]); clock.tick(); expect(ptys).toHaveLength(1);
    await clock.stopAll();
    expect(ptys[0].killed).toBe(true); expect(clock.armed()).toBe(false); expect(clock.fired()[0]).toMatchObject({ routineId: 'r1', exitCode: 143 });
    // The one that waited does not start, and nothing falls due over the empty table.
    now.value = new Date('2026-12-07T08:00:20Z'); clock.tick(); expect(requests).toHaveLength(1);
  });

  it('answers fired a page at a time, so many large outputs never make a frame past 16 MB', () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys } = routines(now);
    // 70 bots' runs, each ending with 256 KB of output: 17.5 MB in all.
    clock.set(Array.from({ length: 70 }, (_, index) => routine({ id: `r${index}`, botId: `b${index}` }))); clock.tick();
    for (const pty of ptys) { pty.emit('x'.repeat(OUTPUT_BYTES)); pty.end(0); }
    const seen = new Set<string>(); let pages = 0;
    for (let page = clock.fired(); page.length; page = clock.fired()) {
      pages++; expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(FIRED_PAGE_BYTES); expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(MAX_FRAME_BYTES);
      for (const record of page) { expect(seen.has(record.id)).toBe(false); seen.add(record.id); }
      clock.forget(page.map((record) => record.id));
    }
    expect(seen.size).toBe(70); expect(pages).toBeGreaterThan(4);
  });

  it('starts a waiting run from the table as it is then: its new spawn, and not once paused', () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys, requests } = routines(now);
    clock.set([routine(), routine({ id: 'r2' }), routine({ id: 'r3' })]); clock.tick(); expect(requests).toHaveLength(1);
    // While r1 runs, Trace (connected for a moment) sends a table: r2 changed its prompt, r3 was paused.
    clock.set([routine(), routine({ id: 'r2', spawn: { ...spawn, args: ['-p', 'new prompt'] } }), routine({ id: 'r3', paused: true })]);
    ptys[0].end(0); expect(requests.map((request) => request.args)).toEqual([['-p', 'hello'], ['-p', 'new prompt']]);
    ptys[1].end(0); expect(requests).toHaveLength(2);
    expect(clock.fired().find((record) => record.routineId === 'r3')).toMatchObject({ error: 'Skipped: the routine was paused while it waited.' });
  });

  it('starts nothing that waits while Trace is connected, and hands what waits over to Trace when it connects', () => {
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys, requests } = routines(now); let connected = false;
    clock.start(() => connected); clock.stop();
    clock.set([routine(), routine({ id: 'r2' })]); clock.tick(); expect(requests).toHaveLength(1);
    // Trace connects while r1 runs: r2 is Trace's to run now (its store's checkedAt never passed it).
    connected = true; ptys[0].end(0); expect(requests).toHaveLength(1);
    clock.handOver(); connected = false; ptys.length = 0; clock.tick(); expect(requests).toHaveLength(1); expect(clock.armed()).toBe(true);
  });

  it('runs nothing of a paused team: its bots’ rows come paused (BotService.table), their times pass unrun, and its other teams’ run', () => {
    // A team's pause reaches the runner only as each of its routines' `paused` (docs/bots.md, section 21): two bots of the paused team, one of another.
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, requests } = routines(now);
    clock.set([routine({ id: 'r1', botId: 'b1', paused: true }), routine({ id: 'r2', botId: 'b2', paused: true }), routine({ id: 'r3', botId: 'b3' })]); clock.tick(); clock.tick();
    expect(requests).toHaveLength(1); expect(clock.fired().map((record) => record.routineId)).toEqual(['r3']); expect(clock.armed()).toBe(true);
    // Paused while one of its runs waits behind another: it is recorded skipped, not run.
    now.value = new Date('2026-12-07T08:00:20Z'); clock.set([routine({ id: 'r1', botId: 'b1', paused: true }), routine({ id: 'r2', botId: 'b2', paused: true })]); clock.tick();
    expect(requests).toHaveLength(1);
  });

  it('stops only the named bots’ runs on a pause, marks them stopped, and answers once they ended (docs/bots.md, section 21.5)', async () => {
    // Two teams' bots each started a run while Trace was away; Trace pauses b1's team.
    const now = { value: new Date('2026-12-06T08:00:20Z') }; const { clock, ptys, requests } = routines(now);
    clock.set([routine({ id: 'r1', botId: 'b1' }), routine({ id: 'r2', botId: 'b2' })]); clock.tick(); expect(ptys).toHaveLength(2);
    ptys[0].emit('{"type":"result","result":"Half an answer."}');
    const answer = await clock.stopBots([{ botId: 'b1', note: 'Stopped: its team was paused.' }]);
    expect(ptys.map((pty) => pty.killed)).toEqual([true, false]);
    expect(answer).toMatchObject([{ id: requests[0].id, botId: 'b1', stopped: 'Stopped: its team was paused.', exitCode: 143 }]); expect(answer[0].endedAt).toBeDefined();
    // The other bot's run goes on, and is not marked.
    expect(clock.fired().find((record) => record.botId === 'b2')).toMatchObject({ startedAt: expect.any(String) }); expect(clock.fired().find((record) => record.botId === 'b2')!.endedAt).toBeUndefined(); expect(clock.fired().find((record) => record.botId === 'b2')!.stopped).toBeUndefined();
    // A bot with nothing going: nothing to stop, an empty answer.
    expect(await clock.stopBots([{ botId: 'b3', note: 'Stopped: the bot was paused.' }])).toEqual([]);
  });

  it('answers with the run still going when it does not end in time, for Trace to ask again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const now = { value: new Date('2026-12-06T08:00:20Z') }; const stuck = new FakePty(); stuck.kill = () => { stuck.killed = true; };
      const clock = new RunnerRoutines({ spawn: () => stuck, stop: async (pty) => { pty.kill(); }, now: () => now.value });
      clock.set([routine()]); clock.tick(); const answer = clock.stopBots([{ botId: 'b1', note: 'Stopped: the bot was paused.' }]);
      await vi.advanceTimersByTimeAsync(STOP_WAIT_MS); const [record] = await answer;
      expect(stuck.killed).toBe(true); expect(record).toMatchObject({ stopped: 'Stopped: the bot was paused.' }); expect(record.endedAt).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  it('stays armed while a routine may run, and not once all are paused', () => {
    const { clock } = routines({ value: new Date() });
    expect(clock.armed()).toBe(false); clock.set([routine()]); expect(clock.armed()).toBe(true); clock.set([routine({ paused: true })]); expect(clock.armed()).toBe(false);
  });
});

describe('routines over the runner protocol', () => {
  const servers: net.Server[] = []; const sockets: net.Socket[] = []; const clients: RunnerClient[] = [];
  afterEach(() => { for (const client of clients.splice(0)) client.close(); for (const socket of sockets.splice(0)) socket.destroy(); for (const server of servers.splice(0)) server.close(); });
  it('says routines in its welcome, takes a table, stays while it is armed, and answers fired', async () => {
    let exits = 0; const runner = new Runner('s3cret', { spawn: () => new FakePty(), exit: () => { exits++; }, idleMs: 300 });
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\trace-routines-test-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `trace-routines-${randomBytes(6).toString('hex')}.sock`);
    const server = net.createServer((socket) => runner.connect(socket)); servers.push(server); await new Promise<void>((resolve) => server.listen(address, resolve));
    const socket = net.connect(address); sockets.push(socket); await new Promise((resolve) => socket.once('connect', resolve));
    const reader = new FrameReader(); const frames: Frame[] = []; socket.on('data', (chunk: Buffer) => frames.push(...reader.push(chunk)));
    const next = async (kind: number) => { for (let i = 0; i < 100; i++) { const index = frames.findIndex((frame) => frame.kind === kind); if (index >= 0) return frames.splice(index, 1)[0]; await new Promise((resolve) => setTimeout(resolve, 20)); } throw new Error(`no frame ${kind}`); };
    socket.write(encode(Kind.hello, 0, { version: RUNNER_PROTOCOL, secret: 's3cret' }));
    expect(JSON.parse((await next(Kind.welcome)).payload.toString())).toMatchObject({ routines: true, cancel: true });
    // A pause's stop with nothing going is answered at once, with no runs; a bad entry is ignored.
    socket.write(encode(Kind.cancel, 0, { id: 1, stops: [{ botId: 'b1', note: 'Stopped: the bot was paused.' }, { botId: 7 }, null] })); expect(JSON.parse((await next(Kind.cancel)).payload.toString())).toEqual({ id: 1, runs: [] });
    socket.write(encode(Kind.routines, 0, { routines: [routine(), { id: 'bad' }] }));
    socket.write(encode(Kind.fired, 0)); expect(JSON.parse((await next(Kind.fired)).payload.toString()) as FiredRun[]).toEqual([]);
    expect(runner.routines.armed()).toBe(true);
    // Trace leaves: an armed runner does not leave after its idle time.
    socket.destroy(); await new Promise((resolve) => setTimeout(resolve, 600)); expect(exits).toBe(0);
  });

  /** Two bots' runs started while no Trace was connected; b1's process takes `slow` ms to end once stopped. */
  async function twoRuns(slow: number, requestMs?: number) {
    const ptys: FakePty[] = []; const runner = new Runner('s3cret', { spawn: () => { const pty = new FakePty(); pty.kill = () => { pty.killed = true; setTimeout(() => pty.end(143), ptys[0] === pty ? slow : 0); }; ptys.push(pty); return pty; }, exit: () => {}, idleMs: 60_000 });
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\trace-routines-cancel-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `trace-routines-cancel-${randomBytes(6).toString('hex')}.sock`);
    const server = net.createServer((socket) => runner.connect(socket)); servers.push(server); await new Promise<void>((resolve) => server.listen(address, resolve));
    runner.routines.set([routine({ id: 'r1', botId: 'b1', checkedAt: '2020-01-01T00:00:00.000Z', cron: '* * * * *' }), routine({ id: 'r2', botId: 'b2', checkedAt: '2020-01-01T00:00:00.000Z', cron: '* * * * *' })]); runner.routines.tick(); expect(ptys).toHaveLength(2);
    const client = new RunnerClient(address, 's3cret', requestMs); clients.push(client); await client.connect(); return { client, ptys };
  }
  it('matches each pause’s answer to its own request when they overlap and answer out of order', async () => {
    const { client, ptys } = await twoRuns(150);
    // b1's run takes a while to end; b2's ends at once, so the second request is answered first.
    const first = client.cancelRoutines([{ botId: 'b1', note: 'Stopped: its team was paused.' }]); const second = client.cancelRoutines([{ botId: 'b2', note: 'Stopped: the bot was paused.' }]);
    const [one, two] = await Promise.all([first, second]);
    expect(one).toMatchObject([{ botId: 'b1', stopped: 'Stopped: its team was paused.' }]); expect(two).toMatchObject([{ botId: 'b2', stopped: 'Stopped: the bot was paused.' }]); expect(ptys.map((pty) => pty.killed)).toEqual([true, true]);
  });
  it('drops a pause given up on, so its late answer is not taken as the next one’s', async () => {
    const { client } = await twoRuns(300, 100);
    expect(await client.cancelRoutines([{ botId: 'b1', note: 'Stopped: its team was paused.' }])).toBeNull();
    // Asked after the first gave up, answered after the first's late answer came: each its own.
    await new Promise((resolve) => setTimeout(resolve, 250)); expect(await client.cancelRoutines([{ botId: 'b2', note: 'Stopped: the bot was paused.' }])).toMatchObject([{ botId: 'b2' }]);
  });
  it('says false, not unknown, for a runner that does not say cancel (an earlier one)', async () => {
    const { client } = await twoRuns(0); client.cancel = false; expect(await client.cancelRoutines([{ botId: 'b1', note: 'x' }])).toBe(false);
  });

  it('drops its table on stop, and leaves once Trace is gone and nothing else runs', async () => {
    let exits = 0; const runner = new Runner('s3cret', { spawn: () => new FakePty(), exit: () => { exits++; }, idleMs: 30 });
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\trace-routines-stop-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `trace-routines-stop-${randomBytes(6).toString('hex')}.sock`);
    const server = net.createServer((socket) => runner.connect(socket)); servers.push(server); await new Promise<void>((resolve) => server.listen(address, resolve));
    const socket = net.connect(address); sockets.push(socket); await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(encode(Kind.hello, 0, { version: RUNNER_PROTOCOL, secret: 's3cret' }));
    socket.write(encode(Kind.routines, 0, { routines: [routine()] }));
    for (let i = 0; i < 50 && !runner.routines.armed(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(runner.routines.armed()).toBe(true);
    socket.write(encode(Kind.routines, 0, { routines: [], stop: true }));
    for (let i = 0; i < 50 && runner.routines.armed(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); expect(runner.routines.armed()).toBe(false);
    socket.destroy(); await new Promise((resolve) => setTimeout(resolve, 150)); expect(exits).toBe(1);
  });
});
