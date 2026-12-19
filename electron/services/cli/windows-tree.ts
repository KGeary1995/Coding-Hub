import { execFile } from 'node:child_process';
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
/** Every running process, from Windows PowerShell in System32 (never whichever PATH finds first). */
export function listProcesses(): Promise<ProcessRow[]> {
  const executable = path.win32.join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => execFile(executable, ['-NoProfile', '-NonInteractive', '-Command', LIST], { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => { const rows = error ? [] : parseRows(String(stdout)); if (rows.length) resolve(rows); else reject(new Error('Windows did not list its processes.')); }));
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
