import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { SCREEN_SERVICE_PORT } from '../shared/screen';
import { ScreenService, serviceWanted } from './services/remote/screen-service-server';
import { bundleOf, bundleVersion, MAC_OPEN, openTraceArgs } from './services/remote/mac-start-agent';
import { startTraceFor } from './services/remote/trace-control-note';

/**
 * Let my other computers start Trace here, on a Mac: run by its LaunchAgent (mac-start-agent.ts) as plain Node, with
 * Trace's own program and ELECTRON_RUN_AS_NODE, never as the Electron app, so macOS does not count Trace.app as open
 * (a Dock or Finder click, and `open -a`, would then reach this, which has no window, instead of starting Trace). Node
 * modules only. It answers /open-trace on the start service's port and starts Trace through Launch Services; the Mac's
 * screen is shared by macOS Screen Sharing, so it captures nothing.
 */
export interface MacServiceOptions {
  root: string; name: string; port: number;
  /** Trace's program, Trace.app/Contents/MacOS/Trace: its bundle is what is opened, and its Info.plist says the version installed. */
  program: string;
  /** Starts Trace (a stand-in for tests): `open -g -a <bundle> --args --hidden`, so it is not this job's child (launchd ends those with it). */
  open?: () => void;
  answers?: () => Promise<boolean>;
}
/** `open`'s environment: this service's own, less ELECTRON_RUN_AS_NODE, which `open` would pass on to the Trace it starts (run as plain Node, it would exit at once). */
export const openEnvironment = (env: NodeJS.ProcessEnv) => { const copy = { ...env }; delete copy.ELECTRON_RUN_AS_NODE; return copy; };
const installedVersion = (program: string) => { try { return bundleVersion(fs.readFileSync(path.join(bundleOf(program) ?? '', 'Contents', 'Info.plist'), 'utf8')); } catch { return null; } };
/** Starts the service; `exit` is called with launchd's meaning: 0 stays stopped (turned off), 1 is started again (Trace updated). */
export async function macStartService(options: MacServiceOptions, exit: (code: number) => void, every = 3000) {
  const { root, program } = options; const version = installedVersion(program);
  const open = options.open ?? (() => { spawn(MAC_OPEN, openTraceArgs(bundleOf(program) ?? ''), { detached: true, stdio: 'ignore', env: openEnvironment(process.env) }).on('error', () => {}).unref(); });
  const service = new ScreenService(root, () => options.name, { viewing: () => {}, openTrace: (from) => startTraceFor(root, from, open, options.answers) });
  service.version = version;
  let port: number; try { port = await service.listen(options.port); } catch { exit(0); return null; }
  // An update replaces Trace.app at the same path: once Info.plist has said another version for half a minute, launchd
  // starts the new one (exit 1). Turned off, or no computer linked any more: it stays stopped (exit 0).
  let outdated = 0;
  const timer = setInterval(() => {
    if (!serviceWanted(root)) { clearInterval(timer); void service.close().finally(() => exit(0)); return; }
    const now = installedVersion(program); outdated = version && now && now !== version ? outdated + 1 : 0;
    if (outdated >= 10) { clearInterval(timer); void service.close().finally(() => exit(1)); }
  }, every);
  return { service, port, stop: async () => { clearInterval(timer); await service.close(); } };
}

const argument = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
// Run by launchd (not imported by a test): an error nothing caught exits, failing (started again) unless it came at once.
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const root = argument('storage'); const startedAt = Date.now();
  process.on('unhandledRejection', () => {});
  process.on('uncaughtException', () => process.exit(Date.now() - startedAt > 60_000 ? 1 : 0));
  if (!root || !path.isAbsolute(root) || !serviceWanted(root)) process.exit(0);
  else void macStartService({ root, name: argument('name') || 'this computer', port: SCREEN_SERVICE_PORT, program: process.execPath }, (code) => process.exit(code));
}
