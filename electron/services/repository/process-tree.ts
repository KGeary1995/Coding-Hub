import { spawn, type ChildProcess } from 'node:child_process';
import { killWindowsTree } from '../cli/windows-tree';

/**
 * Ends a process and everything it started. Node's own execFile timeout ends only the direct child, so a Git hook,
 * the git that `gh repo clone` runs, or a checkout went on working after Trace reported the command as failed.
 */
export function stopTree(pid: number | undefined) {
  // Never PID 0 or 1, or Trace itself (a negative PID would signal a whole process group).
  if (!pid || pid <= 1 || pid === process.pid) return;
  // Not `taskkill /T`, which can take Trace itself for the program's child (windows-tree.ts).
  if (process.platform === 'win32') { void killWindowsTree(pid).catch(() => { /* Already gone. */ }); return; }
  // SIGTERM first: Git removes its *.lock files on it, and SIGKILL would leave .git/index.lock behind (as stop-process.ts).
  const signal = (name: NodeJS.Signals) => { try { process.kill(-pid, name); } catch { try { process.kill(pid, name); } catch { /* Already gone. */ } } };
  signal('SIGTERM'); setTimeout(() => signal('SIGKILL'), 1500).unref();
}

/** How long stopTreeAndWait waits: past stopTree's forced stop (1.5 s), with time for the system to clear away what it ended. */
const STOP_WAIT_MS = 3000;
/**
 * stopTree, resolved once the tree has ended: Trace is about to quit, and its forced stop (a timer) would never come. On
 * a Mac or Linux it waits for the whole process group, which outlives the program when a child ignores SIGTERM. Never rejects.
 */
export async function stopTreeAndWait(pid: number | undefined): Promise<void> {
  if (!pid || pid <= 1 || pid === process.pid) return;
  if (process.platform === 'win32') { await killWindowsTree(pid).catch(() => { /* Already gone. */ }); return; }
  stopTree(pid);
  // Only ESRCH is an empty group: a Mac answers EPERM for one whose ended processes are not cleared away yet.
  const gone = () => { try { process.kill(-pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; } };
  for (const until = Date.now() + STOP_WAIT_MS; !gone() && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * Calls `done` once with the exit code: at `close` (all output read), or `grace` ms after `exit` when a process the
 * program left behind (a test run's background server) holds the output pipes open. Those pipes are then closed, as
 * execFileTree does, so a step cannot stay "running" for ever.
 */
export function onChildEnd(child: ChildProcess, done: (code: number | null) => void, grace = 2000) {
  let called = false; let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (code: number | null) => { if (called) return; called = true; clearTimeout(timer); done(code); };
  child.on('exit', (code) => { timer = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); finish(code); }, grace); });
  child.on('close', finish);
}

export interface TreeOutput { stdout: Buffer; stderr: Buffer }
/** A failure as execFile reports it: `code` (exit code, or ENOENT and the like), `killed` when the time limit ended it. */
export type TreeError = Error & { code?: string | number | null; killed: boolean; stdout: Buffer; stderr: Buffer };
export interface TreeOptions { input?: Buffer; signal?: AbortSignal; cwd?: string; env?: NodeJS.ProcessEnv; windowsHide?: boolean; timeout: number; maxBuffer?: number }

/**
 * Runs a program like execFile, with a time limit that ends the whole process tree. On a Mac or Linux the child leads
 * its own process group (`detached`; execFile does not pass that option on), so the group can be signalled; on Windows
 * taskkill /T finds the tree. Close stdin after any fixed input so prompts cannot wait for the user. Stopped by its
 * `signal`, it settles only once the tree has ended (stopTreeAndWait).
 */
export function execFileTree(file: string, args: string[], options: TreeOptions): Promise<TreeOutput> {
  return new Promise((resolve, reject) => {
    const limit = options.maxBuffer ?? 1024 * 1024; const out: Buffer[] = []; const err: Buffer[] = []; const sizes = { out: 0, err: 0 };
    let timedOut = false; let overflow = false; let settled = false;
    /** `exited`: the program itself ended (its code, and whether before the limit), even while something it left running holds the output open. */
    let exited: { code: number | null; inTime: boolean } | null = null; let grace: ReturnType<typeof setTimeout> | undefined;
    const finish = (error: Error | null, code?: string | number | null) => {
      if (settled) return; settled = true; options.signal?.removeEventListener('abort', abort); clearTimeout(timer); clearTimeout(grace);
      const output = { stdout: Buffer.concat(out), stderr: Buffer.concat(err) };
      const end = () => { if (!error) resolve(output); else reject(Object.assign(error, output, { killed: timedOut, ...(code !== undefined ? { code } : {}) }) as TreeError); };
      if (stopping) void stopping.then(end); else end();
    };
    /** The stop its signal asked for, until the whole tree has ended. */
    let stopping: Promise<void> | undefined;
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, windowsHide: options.windowsHide, detached: process.platform !== 'win32', stdio: [options.input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const collect = (into: Buffer[], key: 'out' | 'err') => (chunk: Buffer) => {
      sizes[key] += chunk.length; if (sizes[key] <= limit) { into.push(chunk); return; }
      if (!overflow) { overflow = true; stopTree(child.pid); wait(); }
    };
    /**
     * Settles from how the program itself ended. A process it left behind (a hook's background job, a daemon) can hold
     * the output open long after, and outlive the stop (its parent is gone, so taskkill /T cannot find it): the pipes
     * are closed instead of waiting for it, as execFile does at its limit.
     */
    const settle = () => {
      if (settled) return; child.stdout?.destroy(); child.stderr?.destroy();
      if (exited?.code === 0 && exited.inTime && !overflow) finish(null);
      else finish(new Error(overflow ? `${file} wrote more output than ${limit} bytes.` : !exited?.inTime ? `${file} timed out.` : `${file} exited with ${exited.code}.`), overflow ? 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' : exited?.code);
    };
    /** Output still in the pipe after the program ends arrives well within this. */
    const wait = () => { grace ??= setTimeout(settle, 2000); };
    child.stdout?.on('data', collect(out, 'out')); child.stderr?.on('data', collect(err, 'err'));
    const stop = () => { timedOut = true; stopTree(child.pid); wait(); };
    const timer = setTimeout(stop, options.timeout);
    const abort = () => { timedOut = true; stopping = stopTreeAndWait(child.pid); wait(); };
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    if (options.input) {
      child.stdin?.on('error', () => { /* An early exit closes stdin. Report its exit status below. */ });
      child.stdin?.end(options.input);
    }
    child.on('error', (error) => finish(error));
    child.on('exit', (code) => { exited = { code, inTime: !timedOut }; wait(); });
    child.on('close', (code) => { exited ??= { code, inTime: !timedOut }; settle(); });
  });
}
