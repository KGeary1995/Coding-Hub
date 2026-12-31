import { AwakeTimer } from '../../../shared/awake-time';
import { spawnChatProcess } from '../chat/chat-process';
import { stopProcess } from '../cli/stop-process';
import type { BotHost, SealedSpawn } from './service';

/**
 * A sealed one-shot run in Trace (docs/bots.md, section 4): its prompt on stdin, its output kept, and stopped once its
 * minutes are over or, with `idleSeconds`, once it has said nothing for that long; time the computer slept counts for neither.
 */
export function sealedRun(spawn: SealedSpawn, minutes: number, idleSeconds?: number, start: typeof spawnChatProcess = spawnChatProcess, end: typeof stopProcess = stopProcess): ReturnType<BotHost['run']> {
  const child = start(spawn.file, spawn.args, { cwd: spawn.cwd, env: spawn.env }); let output = ''; let stderr = ''; let timedOut = false;
  let exited!: () => void; const exit = new Promise<void>((resolve) => { exited = resolve; });
  const stop = () => { void end(child, exit).catch(() => {}); };
  const timer = new AwakeTimer(minutes * 60_000, () => { timedOut = true; stop(); });
  const idle = idleSeconds ? new AwakeTimer(idleSeconds * 1000, () => { timedOut = true; stop(); }) : undefined;
  child.onData((data) => { idle?.refresh(); output = (output + data).slice(-256 * 1024); }); child.onStderr((data) => { idle?.refresh(); stderr = (stderr + data).slice(-16 * 1024); });
  const done = new Promise<{ exitCode: number; output: string; stderr: string; timedOut: boolean }>((resolve) => child.onExit(({ exitCode }) => { timer.clear(); idle?.clear(); exited(); resolve({ exitCode, output, stderr, timedOut }); }));
  child.write(spawn.stdin); child.end?.();
  return { done, stop, pid: child.pid };
}
