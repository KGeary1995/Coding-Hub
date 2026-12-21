import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';

interface Sample { pid: number; parent: number; cpu?: number; memory: number; total?: number }
const run = promisify(execFile);
let last = 0;
let rows: Sample[] = [];
let reading: Promise<void> | undefined;

/** Sample only while the dashboard is open. Read counters, never command lines or environment. */
async function refresh() {
  const windows = process.platform === 'win32';
  const file = windows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/ps';
  const args = windows ? ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.KernelModeTime + $_.UserModeTime) $($_.WorkingSetSize)" }']
    : ['-axo', 'pid=,ppid=,%cpu=,rss='];
  const { stdout } = await run(file, args, { windowsHide: true, timeout: 5000, env: { ...process.env, LC_ALL: 'C' } });
  const now = Date.now();
  const previous = new Map(rows.map(r => [r.pid, r.total]));
  rows = stdout.trim().split(/\r?\n/).flatMap(line => {
    const [pid, parent, counter, size] = line.trim().split(/\s+/).map(Number);
    if (![pid, parent, counter, size].every(Number.isFinite) || pid < 1) return [];
    const old = previous.get(pid);
    const cpu = !windows ? counter : old === undefined || counter < old || now <= last ? undefined : (counter - old) / 100 / (now - last);
    return [{ pid, parent, total: counter, memory: windows ? size / 1024 : size, cpu }];
  });
  last = now;
}
export async function processUsage() {
  if (Date.now() - last > 8000) {
    reading ??= refresh().catch(() => { rows = []; last = Date.now(); }).finally(() => { reading = undefined; });
    await reading;
  }
  const cores = os.cpus().length || 1;
  return (pid: number | undefined) => {
    if (!pid || !rows.some(r => r.pid === pid)) return {};
    const ids = new Set([pid]);
    for (const id of ids) for (const row of rows) if (row.parent === id) ids.add(row.pid);
    const samples = rows.filter(r => ids.has(r.pid));
    return { memory: Math.round(samples.reduce((n, r) => n + r.memory, 0) / 1024),
      cpu: samples.every(r => r.cpu === undefined) ? undefined : Math.round(samples.reduce((n, r) => n + (r.cpu ?? 0), 0) * 10 / cores) / 10 };
  };
}
