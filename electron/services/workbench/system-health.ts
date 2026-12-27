import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HEALTH_RANGES, type HealthFreeze, type HealthGraphics, type HealthLevel, type HealthPoint, type HealthRange, type HealthUse, type SystemHealth } from '../../../shared/system-health';
import type { StallRecord } from '../storage/host-health';

/**
 * The System health page's readings (docs/reference.md): counters and program names only, never a command line, a folder
 * or an environment. Nothing here needs an administrator. Measuring costs something too, so the whole computer is read
 * every 30 s, every 2 s while the page is open, and the list of programs, the dearest reading, only while it is open.
 */
export const BACKGROUND_MS = 30_000; const OPEN_MS = 1800; const PROCESS_MS = 8000; const LEFT_MS = 15_000; const MB = 1_048_576;

/** One program: `time` is the processor time it has had, in ms; `born` tells a parent from a later program with its number (Windows). */
export interface ProcessRow { pid: number; parent: number; memory: number; time: number | null; name: string; born?: number }
/** What the whole computer says. `pressure`: macOS's own 1 (normal), 2 (warning) or 4 (critical). */
export interface Reading { used: number | null; swap: number | null; pressure: number | null; graphics: HealthGraphics | null }
export interface Programs { rows: ProcessRow[]; swap?: number | null; graphics?: HealthGraphics | null; slowedByHeat: boolean | null }
export interface HealthReader { read(): Promise<Reading>; programs(): Promise<Programs>; /** The page closed. */ rest(): void }

/* ---- macOS ---- */
/** Memory used, as Activity Monitor adds it up: apps' own, wired and compressed. Files kept in memory give way, so they count as free. */
export function parseVmStat(text: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]); const pages = (name: string) => { const found = new RegExp(`^${name}:\\s+(\\d+)\\.`, 'm').exec(text); return found ? Number(found[1]) : NaN; };
  const used = (pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page / MB;
  return Number.isFinite(used) && used > 0 ? Math.round(used) : null;
}
export function parseSwap(text: string): number | null { const found = /used = ([\d.]+)([KMG])/.exec(text); return found ? Math.round(Number(found[1]) * { K: 1 / 1024, M: 1, G: 1024 }[found[2] as 'K' | 'M' | 'G']) : null; }
export function parseIoreg(text: string): HealthGraphics | null {
  const number = (name: string) => { const found = new RegExp(`"${name}"=(\\d+)`).exec(text); return found ? Number(found[1]) : null; };
  const used = number('In use system memory'); const percent = number('Device Utilization %'); if (used === null && percent === null) return null;
  return { name: /"model" = "([^"]{1,80})"/.exec(text)?.[1] ?? null, percent, used: used === null ? null : Math.round(used / MB), total: null, shared: true, celsius: null };
}
/** `pmset -g therm`: a speed limit under 100 is a processor held back by heat; macOS says so when there never was one. */
export function parseTherm(text: string): boolean | null { const limit = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(text); return limit ? Number(limit[1]) < 100 : /No thermal warning level/i.test(text) ? false : null; }
const UNITS = { B: 1 / MB, K: 1 / 1024, M: 1, G: 1024, T: MB } as const;
/** `top`'s memory is what a program really costs, its compressed part too; `ps` leaves that out and counts shared files. */
export function parseTop(text: string): ProcessRow[] {
  return text.split('\n').flatMap((line) => {
    const found = /^\s*(\d+)[*+-]?\s+(\d+)\s+([\d.]+)([BKMGT])[+-]?\s+([\d:.]+)\s+(.+?)\s*$/.exec(line); if (!found) return [];
    const parts = found[5].split(':').map(Number); const time = parts.length > 1 && parts.every(Number.isFinite) ? parts.reduce((all, part) => all * 60 + part, 0) * 1000 : null;
    return [{ pid: Number(found[1]), parent: Number(found[2]), memory: Number(found[3]) * UNITS[found[4] as keyof typeof UNITS], time, name: found[6] }];
  });
}

/* ---- Windows ---- */
/** `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu`: the card with the most memory. A value it cannot read is "[N/A]". */
export function parseNvidia(text: string): HealthGraphics | null {
  const number = (value = '') => /^\d+(\.\d+)?$/.test(value) ? Number(value) : null;
  const cards = text.trim().split(/\r?\n/).flatMap((line) => { const cells = line.split(',').map((cell) => cell.trim()); return cells.length === 5 ? [{ name: cells[0].slice(0, 80) || null, percent: number(cells[1]), used: number(cells[2]), total: number(cells[3]), shared: false, celsius: number(cells[4]) }] : []; });
  return cards.sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0] ?? null;
}
/**
 * Read by one PowerShell kept while the page is open, a line in and a block out: starting one costs more than what it
 * reads. The classes are Windows' own counters by their fixed names (typed counter paths are in the person's language).
 */
export const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  'while ($null -ne ($ask = [Console]::In.ReadLine())) {',
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize,CreationDate,Name | ForEach-Object { "p $($_.ProcessId) $($_.ParentProcessId) $($_.KernelModeTime + $_.UserModeTime) $($_.WorkingSetSize) $(if ($_.CreationDate) { $_.CreationDate.Ticks } else { 0 }) $($_.Name)" }',
  'Get-CimInstance Win32_PageFileUsage -Property CurrentUsage | ForEach-Object { "s $($_.CurrentUsage)" }',
  "if ($ask -eq 'graphics') {",
  'Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | ForEach-Object { "g $($_.DedicatedUsage)" }',
  'Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.UtilizationPercentage -gt 0 } | ForEach-Object { "e $($_.UtilizationPercentage) $($_.Name)" }',
  "Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | ForEach-Object { \"r $($_.'HardwareInformation.qwMemorySize') $($_.DriverDesc)\" }",
  '}', "'end'", '[Console]::Out.Flush()', '}',
].join('\n');
/** One block of the script's answer. The graphics part is as Task Manager shows it: the busiest engine, all programs together. */
export function parseWindows(text: string): { rows: ProcessRow[]; swap: number | null; graphics: HealthGraphics | null } {
  const rows: ProcessRow[] = []; let swap: number | null = null; const used: number[] = []; const engines = new Map<string, number>(); const cards: { total: number; name: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [kind, ...cells] = line.trim().split(' ');
    if (kind === 'p') { const [pid, parent, time, memory, born] = cells.slice(0, 5).map(Number); if ([pid, parent, time, memory].every(Number.isFinite) && pid > 0) rows.push({ pid, parent, memory: memory / MB, time: time / 10_000, name: cells.slice(5).join(' ').replace(/\.exe$/i, ''), ...(born > 0 ? { born } : {}) }); }
    else if (kind === 's' && /^\d+$/.test(cells[0] ?? '')) swap = (swap ?? 0) + Number(cells[0]);
    else if (kind === 'g' && /^\d+$/.test(cells[0] ?? '')) used.push(Number(cells[0]) / MB);
    else if (kind === 'e' && /^\d+$/.test(cells[0] ?? '')) { const engine = (cells[1] ?? '').replace(/^pid_\d+_/, ''); engines.set(engine, (engines.get(engine) ?? 0) + Number(cells[0])); }
    else if (kind === 'r' && /^\d+$/.test(cells[0] ?? '')) cards.push({ total: Number(cells[0]) / MB, name: cells.slice(1).join(' ').slice(0, 80) });
  }
  const card = cards.sort((a, b) => b.total - a.total)[0];
  return { rows, swap, graphics: !used.length && !card ? null : { name: card?.name || null, percent: used.length ? Math.min(100, Math.max(0, ...engines.values())) : null, used: used.length ? Math.round(Math.max(...used)) : null, total: card ? Math.round(card.total) : null, shared: false, celsius: null } };
}

/* ---- The readers ---- */
/** How long the list of programs may take: about a second, and many more on a computer short of memory or hard at work. */
const LIST_MS = 15_000;
const run = (file: string, args: string[], timeout = 5000) => new Promise<string>((resolve) => execFile(file, args, { windowsHide: true, timeout, maxBuffer: 4 * MB, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => resolve(error ? '' : stdout)));
export class MacReader implements HealthReader {
  async read(): Promise<Reading> {
    const [memory, system, graphics] = await Promise.all([run('/usr/bin/vm_stat', []), run('/usr/sbin/sysctl', ['vm.swapusage', 'kern.memorystatus_vm_pressure_level']), run('/usr/sbin/ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'])]);
    const pressure = /pressure_level: (\d+)/.exec(system); return { used: parseVmStat(memory), swap: parseSwap(system), pressure: pressure ? Number(pressure[1]) : null, graphics: parseIoreg(graphics) };
  }
  async programs(): Promise<Programs> { const [list, heat] = await Promise.all([run('/usr/bin/top', ['-l', '1', '-stats', 'pid,ppid,mem,time,command'], LIST_MS), run('/usr/bin/pmset', ['-g', 'therm'])]); return { rows: parseTop(list), slowedByHeat: parseTherm(heat) }; }
  rest() { /* Nothing is kept open. */ }
}
export class WindowsReader implements HealthReader {
  private system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'); private nvidia = true; private answered = false; private shell: ChildProcessWithoutNullStreams | null = null;
  async read(): Promise<Reading> {
    let graphics: HealthGraphics | null = null;
    // Without a card of NVIDIA's its tool is missing or says nothing: it is not asked again, unless it has answered before.
    if (this.nvidia) { graphics = parseNvidia(await run(path.join(this.system, 'nvidia-smi.exe'), ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'])); this.answered ||= graphics !== null; this.nvidia = this.answered; }
    return { used: Math.round((os.totalmem() - os.freemem()) / MB), swap: null, pressure: null, graphics };
  }
  async programs(): Promise<Programs> { const { rows, swap, graphics } = parseWindows(await this.ask(this.nvidia ? 'programs' : 'graphics')); return { rows, swap, ...(this.nvidia ? {} : { graphics }), slowedByHeat: null }; }
  private ask(what: string) {
    return new Promise<string>((resolve) => {
      const shell = this.shell ??= spawn(path.join(this.system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], { windowsHide: true });
      let text = ''; shell.stdout.setEncoding('utf8');
      const done = (answer: string) => { clearTimeout(timer); shell.stdout.off('data', heard); shell.off('error', lost); shell.off('exit', lost); resolve(answer); };
      const lost = () => { if (this.shell === shell) this.shell = null; done(''); };
      const heard = (chunk: string) => { text += chunk; if (/(^|\n)end\r?\n$/.test(text)) done(text); };
      const timer = setTimeout(() => { this.rest(); done(''); }, LIST_MS);
      shell.stdout.on('data', heard); shell.on('error', lost); shell.on('exit', lost); shell.stdin.on('error', () => {}); shell.stderr.resume(); shell.stdin.write(`${what}\n`);
    });
  }
  /** Its input closed, the script ends by itself. */
  rest() { const shell = this.shell; this.shell = null; if (shell) { shell.stdin.end(); setTimeout(() => shell.kill(), 2000).unref(); } }
}
class PlainReader implements HealthReader {
  async read(): Promise<Reading> { return { used: Math.round((os.totalmem() - os.freemem()) / MB), swap: null, pressure: null, graphics: null }; }
  async programs(): Promise<Programs> { return { rows: [], slowedByHeat: null }; }
  rest() { /* Nothing is kept open. */ }
}
export const healthReader = (): HealthReader => process.platform === 'darwin' ? new MacReader() : process.platform === 'win32' ? new WindowsReader() : new PlainReader();

/* ---- Who uses it ---- */
export interface Tracked { id: string; kind: 'channel' | 'trace'; pid: number; name: string; engine?: HealthUse['engine']; sessionId?: string }
/** Programs that hold a model in memory, by the name they run under. One of another name counts with the other apps. */
const MODELS: [RegExp, string][] = [[/^strata/i, 'Strata'], [/^ollama/i, 'Ollama'], [/^(lm studio|lms$)/i, 'LM Studio'], [/^llama-/i, 'llama.cpp']];
/**
 * Every program is counted once, with the nearest one above it that Trace knows: what a channel started with that channel,
 * though Trace itself stands above them both. `before`: the last list's processor times, for the share since then.
 */
export function usesOf(rows: ProcessRow[], tracked: Tracked[], before: ReadonlyMap<number, number>, elapsed: number, cores: number): HealthUse[] {
  const byPid = new Map(rows.map((row) => [row.pid, row])); const roots = new Map(tracked.map((item) => [item.pid, item])); const uses = new Map<string, HealthUse>();
  for (const row of rows) {
    let root: Omit<HealthUse, 'memory' | 'cpu'> | undefined; let model: string | undefined; const seen = new Set<number>();
    for (let at: ProcessRow | undefined = row; at && !root && !seen.has(at.pid);) {
      seen.add(at.pid); const known = roots.get(at.pid);
      if (known) root = { id: known.id, kind: known.kind, name: known.name, ...(known.engine ? { engine: known.engine } : {}), ...(known.sessionId ? { sessionId: known.sessionId } : {}) };
      else { const { name } = at; model ??= MODELS.find(([pattern]) => pattern.test(name))?.[1]; }
      // A parent born after its child is another program that was given the number.
      const above: ProcessRow | undefined = byPid.get(at.parent); at = above && (!above.born || !at.born || above.born <= at.born) ? above : undefined;
    }
    // A model a channel started is that channel's; one that stands by itself, or that Trace started, is a line of its own.
    if (model && root?.kind !== 'channel') root = { id: `model:${model}`, kind: 'model', name: model };
    if (!root) continue;
    const use = uses.get(root.id) ?? { ...root, memory: 0, cpu: null }; use.memory += row.memory; const last = before.get(row.pid);
    if (elapsed > 0 && row.time !== null && last !== undefined && row.time >= last) use.cpu = (use.cpu ?? 0) + (row.time - last) / elapsed / cores * 100;
    uses.set(root.id, use);
  }
  return [...uses.values()].map((use) => ({ ...use, memory: Math.round(use.memory), cpu: use.cpu === null ? null : Math.round(Math.min(100, use.cpu) * 10) / 10 }));
}
/** macOS says itself when memory is short, and its memory is nearly always full; on Windows it is what is left. */
export function levelOf(used: number | null, total: number, pressure: number | null): HealthLevel {
  if (pressure !== null) return pressure >= 2 ? 'low' : used !== null && used / total > .9 ? 'busy' : 'fine';
  return used === null ? 'fine' : used / total > .92 ? 'low' : used / total > .85 ? 'busy' : 'fine';
}
/** Today's freezes, newest first. The window and the main process often note the same one: it is told once, at its longest. */
export function freezesOf(stalls: StallRecord[], since: number, lowAt: (time: number) => boolean | null): HealthFreeze[] {
  const list: HealthFreeze[] = [];
  for (const stall of stalls) {
    const time = Date.parse(stall.time); if (time < since || stall.side === 'gpu' || (stall.ms === null && stall.kind !== 'unresponsive')) continue;
    const last = list.at(-1); if (last && Math.abs(time - Date.parse(last.at)) < 2000) { last.ms = Math.max(last.ms ?? 0, stall.ms ?? 0) || null; continue; }
    list.push({ at: stall.time, ms: stall.ms, low: lowAt(time) });
  }
  return list.reverse();
}

type Kept = HealthPoint & { low: boolean };
export interface HealthDependencies { tracked(): Tracked[]; stalls(): StallRecord[]; /** The disk of this folder is the one shown. */ folder: string; now?: () => number; cores?: number; total?: number }
/** How long the last list of programs stands in for ones that did not come. */
const KEPT_MS = 60_000;
export class SystemMonitor {
  private points: Kept[] = []; private last: Reading | null = null; private cpu: { idle: number; all: number } | null = null; private cpuNow: number | null = null; private level: HealthLevel = 'fine'; private next: HealthLevel | null = null;
  private programs: Programs | null = null; private uses: HealthUse[] = []; private times = new Map<number, number>(); private listedAt = 0; private heardAt = 0; private asked = 0;
  private reading: Promise<void> | null = null; private listing: Promise<void> | null = null; private timer: ReturnType<typeof setInterval> | null = null; private now: () => number; private cores: number; private total: number;
  constructor(private deps: HealthDependencies, private reader: HealthReader = healthReader()) { this.now = deps.now ?? Date.now; this.cores = deps.cores ?? (os.cpus().length || 1); this.total = deps.total ?? Math.round(os.totalmem() / MB); }
  start() { this.stop(); void this.sample(); this.timer = setInterval(() => { if (this.asked && this.now() - this.asked > LEFT_MS) { this.asked = 0; this.reader.rest(); } void this.sample(); }, BACKGROUND_MS); this.timer.unref?.(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this.reader.rest(); }
  /** For the word in the sidebar: nothing is measured for it. */
  get current(): HealthLevel { return this.level; }
  private processor() {
    let idle = 0; let all = 0; for (const { times } of os.cpus()) { idle += times.idle; all += times.user + times.nice + times.sys + times.idle + times.irq; }
    const before = this.cpu; this.cpu = { idle, all }; if (before && all > before.all) this.cpuNow = Math.round((1 - (idle - before.idle) / (all - before.all)) * 100);
  }
  /** Joined by whoever asks while one is under way. */
  sample(): Promise<void> {
    return this.reading ??= this.reader.read().then((reading) => {
      const at = this.now(); this.processor(); this.last = reading; const graphics = reading.graphics ?? (at - this.heardAt < 2 * PROCESS_MS ? this.programs?.graphics : null) ?? null; const level = levelOf(reading.used, this.total, reading.pressure);
      // Twice in a row before it changes, so the word in the sidebar does not flicker; the first reading counts at once.
      if (!this.points.length || level === this.next) this.level = level; this.next = level;
      this.points.push({ at, memory: reading.used, cpu: this.cpuNow, gpu: graphics?.percent ?? null, vram: graphics?.used ?? null, low: level === 'low' }); this.thin(at);
    }).catch(() => {}).finally(() => { this.reading = null; });
  }
  /** Every reading of the last two minutes, one in 25 s of the last day. */
  private thin(now: number) {
    let kept = -Infinity; const recent = now - HEALTH_RANGES.live.ms - 10_000;
    this.points = this.points.filter((point) => { if (point.at < now - HEALTH_RANGES.day.ms) return false; if (point.at < recent && point.at - kept < HEALTH_RANGES.hour.every) return false; kept = point.at; return true; });
  }
  private list(): Promise<void> {
    return this.listing ??= this.reader.programs().then((programs) => {
      const at = this.now(); this.listedAt = at;
      // No answer (a computer too busy to give one in time): the last list stays for a while, as it was, rather than an empty page.
      if (!programs.rows.length) { if (!this.programs || at - this.heardAt > KEPT_MS) { this.programs = programs; this.uses = []; } return; }
      this.uses = usesOf(programs.rows, this.deps.tracked(), this.times, this.heardAt ? at - this.heardAt : 0, this.cores); this.times = new Map(programs.rows.flatMap((row) => row.time === null ? [] : [[row.pid, row.time] as const])); this.programs = programs; this.heardAt = at;
    }).catch(() => {}).finally(() => { this.listing = null; });
  }
  async read(range: HealthRange): Promise<SystemHealth> {
    this.asked = this.now(); if (!this.last || this.asked - (this.points.at(-1)?.at ?? 0) >= OPEN_MS) await this.sample();
    // The first list is waited for, and followed soon by a second: shares of the processor need two. Later ones come when they come.
    if (!this.programs) await this.list(); else if (this.asked - this.listedAt >= (this.uses.some((use) => use.cpu !== null) ? PROCESS_MS : 3000)) void this.list();
    const { ms, every } = HEALTH_RANGES[range]; const at = this.now(); let kept = -Infinity; const midnight = new Date(at); midnight.setHours(0, 0, 0, 0);
    const points = this.points.filter((point) => { if (point.at < at - ms || point.at - kept < every) return false; kept = point.at; return true; }).map(({ low: _low, ...point }) => point);
    let disk: SystemHealth['disk'] = null; try { const { bavail, blocks, bsize } = await fs.promises.statfs(this.deps.folder); disk = { free: Math.round(bavail * bsize / MB), total: Math.round(blocks * bsize / MB) }; } catch { /* Not said. */ }
    const near = (time: number) => { const point = this.points.reduce<Kept | null>((best, item) => !best || Math.abs(item.at - time) < Math.abs(best.at - time) ? item : best, null); return point && Math.abs(point.at - time) < 45_000 ? point.low : null; };
    return { platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'other', at, level: this.level, cores: this.cores, memory: { used: this.last?.used ?? null, total: this.total, swap: this.last?.swap ?? this.programs?.swap ?? null }, cpu: this.cpuNow,
      graphics: this.last?.graphics ?? this.programs?.graphics ?? null, slowedByHeat: this.programs?.slowedByHeat ?? null, disk, uses: this.uses, points, freezes: freezesOf(this.deps.stalls(), midnight.getTime(), near) };
  }
}
