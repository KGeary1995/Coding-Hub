import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { StallRecord } from '../storage/host-health';
import { freezesOf, healthReader, levelOf, parseIoreg, parseNvidia, parseSwap, parseTherm, parseTop, parseVmStat, parseWindows, SystemMonitor, usesOf, type HealthReader, type ProcessRow, type Programs, type Reading, type Tracked } from './system-health';

const row = (pid: number, parent: number, memory: number, name = 'node', time: number | null = 0, born?: number): ProcessRow => ({ pid, parent, memory, time, name, ...(born ? { born } : {}) });
/** Every kind of channel, each as a program under the background runner with one of its own. */
const ENGINES = ['claude', 'codex', 'gemini', 'shell', 'custom'] as const;
const channels: Tracked[] = ENGINES.map((engine, index) => ({ id: engine, kind: 'channel', pid: 100 + index * 10, name: '', engine, sessionId: engine }));
const trace: Tracked[] = [{ id: 'trace', kind: 'trace', pid: 1, name: 'Trace itself' }, { id: 'trace', kind: 'trace', pid: 50, name: 'Trace itself' }];

describe('what macOS reports', () => {
  it('adds memory up as Activity Monitor does, without files that give way', () => {
    const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                                     9970.\nPages wired down:                             160051.\nPages purgeable:                                7279.\nFile-backed pages:                            139507.\nAnonymous pages:                              437767.\nPages stored in compressor:                   891376.\nPages occupied by compressor:                 259462.\n';
    expect(parseVmStat(text)).toBe(Math.round((437767 - 7279 + 160051 + 259462) * 16384 / 1048576)); expect(parseVmStat('')).toBeNull(); expect(parseVmStat(text.replace(/Anonymous.*\n/, ''))).toBeNull();
  });
  it('reads swap, the graphics chip and heat, and says nothing where they are missing', () => {
    expect(parseSwap('vm.swapusage: total = 4096.00M  used = 2633.19M  free = 1462.81M  (encrypted)')).toBe(2633); expect(parseSwap('x')).toBeNull();
    expect(parseIoreg('  "model" = "Apple M5"\n "PerformanceStatistics" = {"In use system memory (driver)"=0,"Alloc system memory"=2145402880,"Device Utilization %"=26,"In use system memory"=451624960}')).toEqual({ name: 'Apple M5', percent: 26, used: 431, total: null, shared: true, celsius: null }); expect(parseIoreg('')).toBeNull();
    expect(parseTherm('Note: No thermal warning level has been recorded')).toBe(false); expect(parseTherm(' CPU_Speed_Limit \t= 60')).toBe(true); expect(parseTherm('CPU_Speed_Limit = 100')).toBe(false); expect(parseTherm('')).toBeNull();
  });
  it('reads top’s list: sizes, long running times and names with spaces', () => {
    expect(parseTop('Processes: 501 total\nPID    PPID  MEM   TIME     COMMAND         \n5178   1     8210M 39:27:00 com.apple.Virtua\n852*   1     482M+ 08:57:28 Google Chrome He\n87410  87255 18M-  00:00.62 Trace           \n9      1     4881K 00:07.86 x\n')).toEqual([
      row(5178, 1, 8210, 'com.apple.Virtua', 142_020_000), row(852, 1, 482, 'Google Chrome He', 32_248_000), row(87410, 87255, 18, 'Trace', 620), row(9, 1, 4881 / 1024, 'x', 7860)]);
  });
});
describe('what Windows reports', () => {
  it('takes the largest NVIDIA card, and a value it cannot read as unknown', () => {
    expect(parseNvidia('NVIDIA T400, 0, 100, 2048, 40\r\nNVIDIA GeForce RTX 5070, 37, 5530, 12282, 61\r\n')).toEqual({ name: 'NVIDIA GeForce RTX 5070', percent: 37, used: 5530, total: 12282, shared: false, celsius: 61 });
    expect(parseNvidia('Card, [N/A], 10, 20, [N/A]')).toMatchObject({ percent: null, celsius: null, used: 10 }); expect(parseNvidia('')).toBeNull(); expect(parseNvidia('NVIDIA-SMI has failed because it could not communicate with the driver.')).toBeNull();
  });
  it('reads one block of the script: programs, the page file, and other makers’ cards by their busiest engine', () => {
    const read = parseWindows('p 100 4 125000000 52428800 638000000000000000 claude.exe\r\np 0 0 1 1 0 System Idle Process\r\np 7 100 0 1048576 0 My Tool.exe\r\ns 512\r\ns 12\r\ng 1048576\r\ng 4294967296\r\ne 30 pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D\r\ne 25 pid_2_luid_0x0_0x1_phys_0_eng_0_engtype_3D\r\ne 40 pid_2_luid_0x0_0x1_phys_0_eng_5_engtype_Copy\r\nr  Basic Display\r\nr 17163091968 AMD Radeon RX 9070\r\nend\r\n');
    expect(read).toEqual({ rows: [row(100, 4, 50, 'claude', 12_500, 638000000000000000), row(7, 100, 1, 'My Tool', 0)], swap: 524, graphics: { name: 'AMD Radeon RX 9070', percent: 55, used: 4096, total: 16368, shared: false, celsius: null } });
    expect(parseWindows('end').graphics).toBeNull();
  });
});
describe('who uses it', () => {
  it('counts what each kind of channel started with that channel, and the rest of Trace with Trace', () => {
    const rows = [row(1, 0, 200), row(2, 1, 100), row(50, 1, 30), ...channels.flatMap(({ pid }, index) => [row(pid, 50, 10 + index), row(pid + 1, pid, 5), row(pid + 2, pid + 1, 1)]), row(900, 0, 5000, 'Chrome')];
    const uses = usesOf(rows, [...trace, ...channels], new Map(), 0, 8);
    for (const [index, engine] of ENGINES.entries()) expect(uses.find((use) => use.id === engine), engine).toEqual({ id: engine, kind: 'channel', name: '', engine, sessionId: engine, memory: 16 + index, cpu: null });
    expect(uses.find((use) => use.id === 'trace')).toMatchObject({ memory: 330 }); expect(uses).toHaveLength(6);
  });
  it('shares the processor by what each had since the last list', () => {
    const rows = [row(100, 50, 10, 'claude', 3000), row(101, 100, 1, 'node', 500)]; const claude = channels.slice(0, 1);
    expect(usesOf(rows, claude, new Map([[100, 1000]]), 4000, 10)[0].cpu).toBe(5); expect(usesOf(rows, claude, new Map(), 4000, 10)[0].cpu).toBeNull(); expect(usesOf(rows, claude, new Map([[100, 9000]]), 4000, 10)[0].cpu).toBeNull();
  });
  it('knows programs that run models by name, and leaves one that a channel started with its channel', () => {
    const uses = usesOf([row(5, 0, 20, 'strata-desktop'), row(6, 5, 6000, 'python3.12'), row(7, 0, 100, 'ollama'), row(100, 50, 10, 'claude'), row(8, 100, 40, 'ollama')], channels, new Map(), 0, 8);
    expect(uses.map(({ kind, name, memory }) => [kind, name, memory])).toEqual([['model', 'Strata', 6020], ['model', 'Ollama', 100], ['channel', '', 50]]);
  });
  it('does not take a program for a channel’s because its parent’s number was given out again, and ends on a loop', () => {
    expect(usesOf([row(100, 50, 10, 'claude', 0, 500), row(7, 100, 99, 'old', 0, 400), row(20, 21, 1), row(21, 20, 1)], channels, new Map(), 0, 8)).toEqual([expect.objectContaining({ id: 'claude', memory: 10 })]);
  });
  it('goes by macOS’s own word for short memory, and elsewhere by what is left', () => {
    expect([levelOf(15800, 16384, 1), levelOf(13000, 16384, 1), levelOf(9000, 16384, 2), levelOf(9000, 16384, 4)]).toEqual(['busy', 'fine', 'low', 'low']);
    expect([levelOf(31000, 32768, null), levelOf(28500, 32768, null), levelOf(9000, 32768, null), levelOf(null, 32768, null)]).toEqual(['low', 'busy', 'fine', 'fine']);
  });
  it('tells a freeze once, newest first, and none of the graphics process’s or from before', () => {
    const stall = (time: string, side: StallRecord['side'], ms: number | null, kind = 'main-stall'): StallRecord => ({ time, side, kind, ms, job: null });
    expect(freezesOf([stall('2026-12-26T10:00:00.000Z', 'main', 900), stall('2026-12-27T10:00:00.000Z', 'main', 400), stall('2026-12-27T10:00:01.000Z', 'window', 700, 'long-task'), stall('2026-12-27T11:00:00.000Z', 'gpu', null, 'gpu-gone'), stall('2026-12-27T12:00:00.000Z', 'window', null, 'unresponsive'), stall('2026-12-27T12:00:09.000Z', 'window', null, 'responsive')], Date.parse('2026-12-27T08:00:00.000Z'), (time) => time > Date.parse('2026-12-27T11:30:00.000Z')))
      .toEqual([{ at: '2026-12-27T12:00:00.000Z', ms: null, low: true }, { at: '2026-12-27T10:00:00.000Z', ms: 700, low: false }]);
  });
});
describe('the monitor', () => {
  const reading = (patch: Partial<Reading> = {}): Reading => ({ used: 8000, swap: 0, pressure: 1, graphics: null, ...patch });
  function monitor(readings: Partial<Reading> = {}) {
    let time = Date.parse('2026-12-27T20:00:00.000Z'); const state = { reading: reading(readings), programs: { rows: [row(100, 1, 40, 'claude')], slowedByHeat: false } as Programs };
    const reader = { read: vi.fn(async () => state.reading), programs: vi.fn(async () => state.programs), rest: vi.fn() } satisfies HealthReader;
    const health = new SystemMonitor({ tracked: () => channels, stalls: () => [], folder: os.tmpdir(), now: () => time, cores: 4, total: 16384 }, reader); return { health, reader, state, pass: (ms: number) => { time += ms; } };
  }
  it('lists programs only for the open page, and measures no more often than every two seconds for it', async () => {
    const { health, reader, pass } = monitor(); await health.sample(); expect(reader.programs).not.toHaveBeenCalled(); expect(health.current).toBe('fine');
    const first = await health.read('live'); expect(reader.read).toHaveBeenCalledTimes(1); expect(reader.programs).toHaveBeenCalledTimes(1); expect(first).toMatchObject({ level: 'fine', cores: 4, memory: { used: 8000, total: 16384, swap: 0 }, uses: [{ id: 'claude', memory: 40 }] }); expect(first.disk!.total).toBeGreaterThan(0);
    pass(500); await health.read('live'); expect(reader.read).toHaveBeenCalledTimes(1); pass(2000); await health.read('live'); expect(reader.read).toHaveBeenCalledTimes(2); expect(reader.programs).toHaveBeenCalledTimes(1);
    pass(2000); await health.read('live'); expect(reader.programs).toHaveBeenCalledTimes(2);
  });
  it('keeps the last list for a minute when a busy computer gives none in time, and shares the processor over the whole gap', async () => {
    const { health, state, pass } = monitor(); const list = (time: number): Programs => ({ rows: [row(100, 1, 40, 'claude', time)], slowedByHeat: false }); const none: Programs = { rows: [], slowedByHeat: null };
    // `read` starts a list and does not wait for a later one: asked twice, the second sees it.
    const next = async (programs: Programs, ms: number) => { state.programs = programs; pass(ms); await health.read('live'); await Promise.resolve(); return (await health.read('live')).uses; };
    state.programs = list(1000); expect((await health.read('live')).uses).toHaveLength(1);
    expect(await next(none, 10_000)).toMatchObject([{ id: 'claude', memory: 40 }]); expect(await next(list(9000), 10_000)).toMatchObject([{ id: 'claude', cpu: 10 }]);
    expect(await next(none, 50_000)).toHaveLength(1); expect(await next(none, 20_000)).toEqual([]); expect(await next(list(9000), 10_000)).toHaveLength(1);
  });
  it('changes its level once two readings agree', async () => {
    const { health, state, pass } = monitor(); await health.sample(); state.reading = reading({ pressure: 2 }); pass(30_000); await health.sample(); expect(health.current).toBe('fine'); pass(30_000); await health.sample(); expect(health.current).toBe('low');
    state.reading = reading(); pass(30_000); await health.sample(); expect(health.current).toBe('low'); pass(30_000); await health.sample(); expect(health.current).toBe('fine');
  });
  it('keeps two minutes whole and a day thinly, and gives each range its own', async () => {
    const { health, pass } = monitor(); for (let at = 0; at < 300; at++) { await health.sample(); pass(2000); }
    const live = (await health.read('live')).points; const hour = (await health.read('hour')).points; const day = (await health.read('day')).points;
    expect(live.length).toBeGreaterThan(55); expect(hour.length).toBeLessThan(30); expect(hour.length).toBeGreaterThan(18); expect(day.length).toBeLessThan(5); expect(live[0]).not.toHaveProperty('low');
    pass(25 * 3_600_000); await health.sample(); expect((await health.read('day')).points).toHaveLength(1);
  });
  it('keeps on when a reading fails, and rests when the page is left', async () => {
    vi.useFakeTimers(); try {
      const { health, reader, pass } = monitor(); reader.read.mockRejectedValueOnce(new Error('no')); health.start(); await vi.advanceTimersByTimeAsync(0); await health.read('live'); expect(reader.rest).toHaveBeenCalledTimes(1);
      pass(30_000); await vi.advanceTimersByTimeAsync(30_000); expect(reader.rest).toHaveBeenCalledTimes(2); expect(reader.read.mock.calls.length).toBeGreaterThan(1); health.stop(); const calls = reader.read.mock.calls.length; await vi.advanceTimersByTimeAsync(90_000); expect(reader.read).toHaveBeenCalledTimes(calls);
    } finally { vi.useRealTimers(); }
  });
});
describe.runIf(process.platform === 'darwin' || process.platform === 'win32')('this computer itself', () => {
  it('is read twice over, with this very program in the list', async () => {
    const reader = healthReader(); try {
      const now = await reader.read(); const total = os.totalmem() / 1048576; expect(now.used).toBeGreaterThan(200); expect(now.used).toBeLessThan(total);
      for (let round = 0; round < 2; round++) { const { rows } = await reader.programs(); const own = rows.find((item) => item.pid === process.pid); expect(own, `round ${round}`).toBeDefined(); expect(own!.memory).toBeGreaterThan(5); expect(own!.parent).toBe(process.ppid); expect(own!.time).toBeGreaterThan(0); }
      if (process.platform === 'darwin') expect([1, 2, 4]).toContain(now.pressure);
    } finally { reader.rest(); }
  }, 60_000);
});
