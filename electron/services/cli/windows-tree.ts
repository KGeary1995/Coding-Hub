import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** A running process as Windows lists it: its ID, its parent's ID, and when it started (milliseconds; 0 when Windows does not say). */
export interface ProcessRow { pid: number; parent: number; started: number }

/**
 * The processes `root` started, and theirs, `root` first (Windows only).
 *
 * `taskkill /T` builds this tree from parent IDs alone. A process keeps its parent's ID after the parent ends, and
 * Windows gives a freed ID to a later program: once a channel's program got the ID of whatever started Trace (the
 * installer after an update, long gone), `taskkill /T` took Trace for that program's child and ended it with the channel
 * (found 2026-12-18: Trace ended with no crash report, mid-stop). So a child counts only when it started no earlier than
 * its parent, and `protect` (Trace itself) and everything it descends from are never in the tree, whatever the IDs say.
 */
export function treeOf(rows: readonly ProcessRow[], root: number, protect: readonly number[] = []): number[] {
  const byPid = new Map(rows.map((row) => [row.pid, row])); const start = byPid.get(root); if (!start) return [];
  /** A real child: listed under this parent, and not older than it (0: unknown, counted as a child only of a parent whose start is unknown too). */
  const childOf = (row: ProcessRow, parent: ProcessRow) => row.parent === parent.pid && row.pid !== parent.pid && (parent.started === 0 ? row.started === 0 : row.started >= parent.started);
  const kept = new Set<number>();
  for (const pid of protect) { let at = byPid.get(pid); kept.add(pid); for (let n = 0; at && n < 64; n++) { const above = byPid.get(at.parent); if (!above || !childOf(at, above) || kept.has(above.pid)) break; kept.add(above.pid); at = above; } }
  if (kept.has(root)) return [];
  const tree = [root]; const seen = new Set(tree);
  for (let at = 0; at < tree.length; at++) { const parent = byPid.get(tree[at])!; for (const row of rows) if (!seen.has(row.pid) && !kept.has(row.pid) && childOf(row, parent)) { seen.add(row.pid); tree.push(row.pid); } }
  return tree;
}

/** Reads `pid parent started` lines (listProcesses); a line that is not three whole numbers is left out. */
export function parseRows(text: string): ProcessRow[] {
  return text.split(/\r?\n/).flatMap((line) => { const [pid, parent, started] = line.trim().split(/\s+/).map(Number); return Number.isSafeInteger(pid) && pid > 0 && Number.isSafeInteger(parent) && Number.isSafeInteger(started) ? [{ pid, parent, started }] : []; });
}

const LIST = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { [long]($_.CreationDate.ToFileTimeUtc() / 10000) } else { 0 }) }";
/** Windows PowerShell in System32 (never whichever PATH finds first). */
const powershell = () => path.win32.join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
/** One PowerShell started for the list alone: about half a second on an idle computer, many seconds on a busy one. */
function listOnce(): Promise<ProcessRow[]> {
  return new Promise((resolve, reject) => execFile(powershell(), ['-NoProfile', '-NonInteractive', '-Command', LIST], { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => { const rows = error ? [] : parseRows(String(stdout)); if (rows.length) resolve(rows); else reject(new Error('Windows did not list its processes.')); }));
}
/**
 * A PowerShell kept running that lists the processes each time it is asked (a line on its input, the list and an end
 * mark on its output). Starting PowerShell is what takes the time: with the computer busy a fresh one took over 8 s, so
 * a stopped check or command's children lived that much longer, or were not found at all (seen 2026-12-19, five tests
 * failing under load). Asked of a warm one, the list comes in a fraction of a second. It ends when Trace does (its input
 * closes), keeps Trace from nothing (unref), and any trouble with it falls back to listOnce.
 */
class Lister {
  private child: ChildProcessWithoutNullStreams | null = null; private buffer = ''; private waiting: { mark: string; done: (rows: ProcessRow[] | null) => void }[] = [];
  private start() {
    const child = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', '-'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); this.child = child; this.buffer = '';
    // Only while it is the one in use: an earlier child's late exit must not answer what was asked of the one started after it.
    const gone = () => { if (this.child !== child) return; this.child = null; for (const item of this.waiting.splice(0)) item.done(null); };
    child.on('error', gone); child.on('exit', gone); child.stdin.on('error', () => {}); child.stderr.on('data', () => {});
    child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8'); if (this.buffer.length > 8 * 1024 * 1024) { this.stop(); return; }
      for (;;) { const next = this.waiting[0]; if (!next) { this.buffer = ''; return; } const at = this.buffer.indexOf(next.mark); if (at < 0) return; const text = this.buffer.slice(0, at); this.buffer = this.buffer.slice(at + next.mark.length); this.waiting.shift(); next.done(parseRows(text)); }
    });
    child.unref(); for (const stream of [child.stdin, child.stdout, child.stderr]) (stream as unknown as { unref?: () => void }).unref?.();
  }
  stop() { const child = this.child; this.child = null; try { child?.stdin.end(); child?.kill(); } catch { /* Gone already. */ } for (const item of this.waiting.splice(0)) item.done(null); }
  /** The list, or null when it did not come within `limit` (the worker is then started again next time). */
  ask(limit: number): Promise<ProcessRow[] | null> {
    return new Promise((resolve) => {
      try { if (!this.child) this.start(); } catch { resolve(null); return; }
      const mark = `---trace-list-${randomUUID()}---`; let settled = false;
      const done = (rows: ProcessRow[] | null) => { if (settled) return; settled = true; clearTimeout(timer); resolve(rows && rows.length ? rows : null); };
      const timer = setTimeout(() => { done(null); this.stop(); }, limit); timer.unref?.();
      this.waiting.push({ mark, done });
      try { this.child!.stdin.write(`${LIST}; '${mark}'\n`); } catch { done(null); this.stop(); }
    });
  }
}
const lister = new Lister();
/** Starts the kept PowerShell ahead of the first stop (main.ts, once Trace is up), so that one does not wait for it. */
export function warmProcessList() { if (process.platform === 'win32' && !nativeLister()) void lister.ask(15000).catch(() => {}); }
/**
 * Trace's own lister (native/trace-procs.c, built into dist-electron/native and shipped with the app): a few
 * milliseconds, where starting PowerShell takes from half a second to many. Beside the compiled code, or under the
 * repository's dist-electron when run from source. Null when it is not there (a source run without C++ build tools).
 */
const nativeLister = (() => { let found: string | null | undefined; return () => found !== undefined ? found : found = [path.resolve(__dirname, '..', '..', '..', 'native', 'trace-procs.exe'), path.resolve(__dirname, '..', '..', '..', 'dist-electron', 'native', 'trace-procs.exe')].find((file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }) ?? null; })();
function listNative(file: string): Promise<ProcessRow[] | null> {
  return new Promise((resolve) => execFile(file, [], { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => { const rows = error ? [] : parseRows(String(stdout)); resolve(rows.length ? rows : null); }));
}
/** Every running process: from Trace's own lister, else the kept PowerShell, else a PowerShell started for it. */
export async function listProcesses(): Promise<ProcessRow[]> {
  const file = nativeLister(); const rows = file ? await listNative(file) : null;
  return rows ?? await lister.ask(4000) ?? listOnce();
}

export interface TreeDependencies { list?: () => Promise<ProcessRow[]>; kill?: (pid: number) => void; self?: number }
/**
 * Ends `pid` and everything it started (treeOf), `pid` first so it starts nothing more. When Windows cannot list its
 * processes, only `pid` is ended: never a tree guessed from IDs. Rejects when `pid` itself could not be ended (access
 * denied); one already gone is fine.
 */
export async function killWindowsTree(pid: number, dependencies: TreeDependencies = {}): Promise<void> {
  const self = dependencies.self ?? process.pid;
  if (!Number.isSafeInteger(pid) || pid <= 4 || pid === self) throw new Error('Not a process Trace may end.');
  const kill = dependencies.kill ?? ((id: number) => process.kill(id, 'SIGKILL'));
  /** Whether it is gone now: ended here, or already gone (ESRCH). */
  const end = (id: number) => { try { kill(id); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; } };
  let rows: ProcessRow[] | null; try { rows = await (dependencies.list ?? listProcesses)(); } catch { rows = null; }
  if (!rows) { if (!end(pid)) throw new Error('Windows process termination failed.'); return; }
  const tree = treeOf(rows, pid, [self]);
  // Not listed: it has ended. Listed but protected (Trace descends from it): refused, nothing is ended.
  if (!tree.length) { if (rows.some((row) => row.pid === pid)) throw new Error('Not a process Trace may end.'); return; }
  let rootEnded = true; for (const id of tree) { const ok = end(id); if (id === pid) rootEnded = ok; }
  if (!rootEnded) throw new Error('Windows process termination failed.');
}
