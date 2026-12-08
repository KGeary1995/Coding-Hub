import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { HubError } from '../cli/engine-adapter';

/**
 * Let my other computers start Trace here, on a Mac (after 1.63.1). Windows has its screen service, started at sign-in; a
 * Mac gets a smaller one (mac-start-service.ts, which only starts Trace) from a per-user LaunchAgent: launchd runs it at
 * login, and again if it fails. It runs as plain Node (ELECTRON_RUN_AS_NODE, as the background runner does): run as the
 * Electron app, macOS would count Trace.app as open, so `open -a` and a Dock or Finder click would only reach the service,
 * which has no window, and Trace would not start. Only this file and mac-start-service.ts know about macOS.
 */
export const AGENT_LABEL = 'com.codinghub.desktop.start';
/** Trace's bundle identifier (electron-builder's appId), so System Settings → Login Items lists the agent under Trace. */
const BUNDLE_ID = 'com.codinghub.desktop';
const LAUNCHCTL = '/bin/launchctl';
export const MAC_OPEN = '/usr/bin/open';
/**
 * The agent's program: Trace, through a fixed shell line that runs it only while it is still there. Trace.app moved to
 * the Trash (a Mac app has no uninstall step) then exits 0, which launchd does not restart, instead of failing every few
 * seconds. The paths are arguments ($0, $@), never part of the line.
 */
const GUARD = '[ -x "$0" ] || exit 0; exec "$0" "$@"';

/** Escaped for the plist, with control characters (which XML cannot hold, so launchd would refuse the file) removed. */
const xml = (text: string) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
/**
 * The LaunchAgent: at login (RunAtLoad), started again by launchd only after a failing exit (KeepAlive SuccessfulExit
 * false), so the service turning itself off (exit 0) stays off, and one that finds Trace updated (exit 1) comes back
 * on the new version: /Applications/Trace.app keeps its path. ProcessType Background: macOS may run it at low priority.
 */
export function agentPlist(program: string, args: string[]) {
  const strings = ['/bin/sh', '-c', GUARD, program, ...args].map((item) => `\t\t<string>${xml(item)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${AGENT_LABEL}</string>
\t<key>AssociatedBundleIdentifiers</key>
\t<string>${BUNDLE_ID}</string>
\t<key>ProgramArguments</key>
\t<array>
${strings}
\t</array>
\t<key>EnvironmentVariables</key>
\t<dict>
\t\t<key>ELECTRON_RUN_AS_NODE</key>
\t\t<string>1</string>
\t</dict>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<dict>
\t\t<key>SuccessfulExit</key>
\t\t<false/>
\t</dict>
\t<key>ThrottleInterval</key>
\t<integer>30</integer>
\t<key>ProcessType</key>
\t<string>Background</string>
</dict>
</plist>
`;
}
/** The .app bundle a program runs from (`/Applications/Trace.app`), or null when it is not in one (a source run). */
export function bundleOf(program: string): string | null { const match = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(program); return match ? match[1] : null; }
/** The version in a bundle's Info.plist (CFBundleShortVersionString), or null. */
export function bundleVersion(infoPlist: string): string | null { return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]{1,40})<\/string>/.exec(infoPlist)?.[1] ?? null; }
/** The service's script inside the app (`appPath`: app.getAppPath(), the app.asar), run by Trace's program as Node. */
export const macServiceScript = (appPath: string) => path.join(appPath, 'dist-electron', 'electron', 'mac-start-service.js');
/** Trace in the background (-g), hidden in the menu bar (--hidden, as at login), through Launch Services. */
export const openTraceArgs = (bundle: string) => ['-g', '-a', bundle, '--args', '--hidden'];
/** Whether Trace answers on its remote's port here: opening it again would only bring up its window. */
export function traceAnswers(port: number, wait = 1000) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port }); const timer = setTimeout(() => { socket.destroy(); resolve(false); }, wait);
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true); }); socket.once('error', () => { clearTimeout(timer); resolve(false); });
  });
}

/** Runs a program, resolving with its exit code and output (a stand-in for tests). */
export type RunAgentProgram = (file: string, args: string[]) => Promise<{ code: number; output: string }>;
const runProgram: RunAgentProgram = (file, args) => new Promise((resolve) => execFile(file, args, { timeout: 20000 }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: `${stdout}${stderr}` })));
/** The plist file's reads and writes (a stand-in for tests). */
export interface AgentFiles { read(file: string): string | null; write(file: string, text: string): void; remove(file: string): void }
const nodeFiles: AgentFiles = {
  read: (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } },
  write: (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const temporary = `${file}.${process.pid}.tmp`; fs.writeFileSync(temporary, text, { mode: 0o644 }); fs.renameSync(temporary, file); },
  remove: (file) => fs.rmSync(file, { force: true }),
};

/**
 * Puts the LaunchAgent in place while it is wanted (the setting on, and a computer linked here) and takes it away when
 * not. launchctl runs only when something changed, or when the service does not answer.
 */
export class MacStartAgent {
  constructor(private home: string, private uid: number, private answers: () => Promise<boolean>, private run: RunAgentProgram = runProgram, private files: AgentFiles = nodeFiles) {}
  get file() { return path.join(this.home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`); }
  private get target() { return `gui/${this.uid}`; }
  get installed() { return this.files.read(this.file) !== null; }
  async apply(wanted: boolean, program: string, args: string[]): Promise<'installed' | 'started' | 'unchanged' | 'removed' | 'none'> {
    if (!wanted) {
      if (!this.installed) return 'none';
      await this.run(LAUNCHCTL, ['bootout', `${this.target}/${AGENT_LABEL}`]); this.files.remove(this.file); return 'removed';
    }
    const text = agentPlist(program, args);
    if (this.files.read(this.file) === text) {
      if (await this.answers()) return 'unchanged';
      // Loaded at login but stopped (it turned itself off while not wanted): start it. Not loaded at all: load it.
      if ((await this.run(LAUNCHCTL, ['kickstart', `${this.target}/${AGENT_LABEL}`])).code === 0) return 'started';
    } else {
      this.files.write(this.file, text);
      // A changed agent (Trace moved, or renamed this computer) is unloaded first: bootstrap refuses one already loaded.
      await this.run(LAUNCHCTL, ['bootout', `${this.target}/${AGENT_LABEL}`]);
    }
    const loaded = await this.run(LAUNCHCTL, ['bootstrap', this.target, this.file]);
    if (loaded.code !== 0) throw new HubError('START_AGENT', `macOS did not start the part of Trace that lets your other computers start it (launchctl ${loaded.code}: ${loaded.output.trim().split('\n')[0]?.slice(0, 200) || 'no reason given'}). If System Settings → General → Login Items lists Trace as not allowed in the background, allow it there.`);
    return 'installed';
  }
}
