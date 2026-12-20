import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { app } from 'electron';
import { HubError } from '../cli/engine-adapter';
import { save } from '../workbench/local-store';
import { INPUT_HELPER_FOLDER, inputPipeName, inputPipePath, SCREEN_SERVICE_PATH, SCREEN_SERVICE_PORT, type ScreenShareStatus } from '../../../shared/screen';
import { linkedHere, localScreenToken, saveStartEnabled, SHARE_FILE, shareSetting, startEnabled } from './screen-service-server';
import { POWERSHELL, windowsPowerShellEnv } from './screen-input';
import type { RunTailscale } from './tailscale';

/** The name of the sign-in entry (Settings → Apps → Startup lists it). */
const LOGIN_NAME = 'Trace screen sharing';
/** The scheduled task that starts the service's administrator side at sign-in (Task Scheduler lists it). */
export const TASK_NAME = 'Trace screen sharing (administrator)';
/** How often Trace, while open, checks that the service it shares the screen with is still running. */
const WATCH_MS = 60_000;
/** How long a service that is no longer wanted may take to see the switch and quit (it looks every 3 s). */
const GIVE_WAY_MS = 8000;

/** Runs a program; resolves with its exit code, what it wrote, and whether it was ended for taking too long (for tests, a stand-in). */
export type RunProgram = (file: string, args: string[]) => Promise<{ code: number; output: string; timedOut?: boolean }>;
/** How long a program may run, a permission prompt included: the person has this long to answer Windows. */
const RUN_TIMEOUT = 120000;
const runProgram: RunProgram = (file, args) => new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: RUN_TIMEOUT, ...(file === POWERSHELL ? { env: windowsPowerShellEnv() } : {}) }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: `${stdout}${stderr}`, ...(error?.killed ? { timedOut: true } : {}) })));
/**
 * What PowerShell said, as text. With its output redirected it writes errors and progress as CLIXML (`#< CLIXML`, then
 * `<Objs>`): only the error records are kept, decoded, so a progress record ("Preparing modules for first use") is never
 * shown as the reason something failed.
 */
export function powershellText(output: string) {
  if (!output.includes('#< CLIXML')) return output.trim();
  const xml = (text: string) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const errors = [...output.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((match) => xml(match[1]));
  return [output.slice(0, output.indexOf('#< CLIXML')), errors.join('')].join('\n').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join('\n');
}

/** A PowerShell single-quoted string. */
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;
/**
 * One Windows command line from arguments, each in double quotes (paths may have spaces; none has quotes). Backslashes
 * right before the closing quote are doubled, as Windows reads arguments: `"D:\"` would escape the quote and run into the
 * next argument, so a data folder at a drive root lost --elevated.
 */
export const commandLine = (args: string[]) => args.map((arg) => `"${arg.replace(/"/g, '').replace(/(\\+)$/, '$1$1')}"`).join(' ');
const encode = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

/** Where the protected helper is copied, and its process ended, as PowerShell lines (Program Files: administrators only). */
const HELPER_PLACE = [`$folder = Join-Path $env:ProgramFiles ${quote(INPUT_HELPER_FOLDER)}`, "$target = Join-Path $folder 'trace-input.exe'"];
/** Ends the helper and waits (up to 10 s) until it has exited: Stop-Process returns before Windows lets go of its file, which the copy then replaces. */
const STOP_HELPER = "$running = @(Get-Process -Name 'trace-input' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }); $running | Stop-Process -Force -ErrorAction SilentlyContinue; $running | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue";
/**
 * Ends Trace runs a task set up before 1.46 started as administrator (`--screen-service … --elevated`: the old input
 * relay, or up to 1.28.0 the whole service), whatever its program is named: only an administrator may end them.
 */
export const STOP_LEGACY = "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*--screen-service*' -and $_.CommandLine -like '*--elevated*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
/** The administrator step's error, kept in the helper's folder: only administrators may write there, so what Trace reads back was written by the step. */
export const ADMIN_ERROR_FILE = 'last-error.txt';
/**
 * Runs a script as administrator so that its error is kept: Windows gives back only the exit code of a program started
 * with RunAs (its output cannot be redirected), so a failure was said as "code 1". The error is written with this run's
 * id first, so an older one is never taken for it; nothing is written when the folder is not there (a removal deleted it).
 */
export function notedScript(script: string, run: string) {
  return [
    'try {', script, '} catch {',
    '  $failure = $_.Exception.Message',
    `  try { $place = Join-Path $env:ProgramFiles ${quote(INPUT_HELPER_FOLDER)}; if (Test-Path -LiteralPath $place -PathType Container) { Set-Content -LiteralPath (Join-Path $place ${quote(ADMIN_ERROR_FILE)}) -Value (${quote(run)} + [Environment]::NewLine + $failure) -Encoding UTF8 } } catch { }`,
    '  exit 1',
    '}',
  ].join('\n');
}
/**
 * The script that registers the task, run as administrator: at sign-in of this Windows user, with their highest rights,
 * only while they are signed in (it needs their desktop), never stopped for running long, started again if it fails.
 * The task runs the protected helper (native/trace-input.c, from 1.46), not Trace: it is copied from this Trace into
 * Program Files\Trace Input, a folder only administrators and SYSTEM may change, and checked against the SHA-256 Trace
 * measured before asking Windows' permission, so a file swapped in between is not set up. Trace's updates never touch it.
 */
export function registerTaskScript(helper: string, sha256: string, user: string) {
  return [
    "$ErrorActionPreference = 'Stop'",
    ...HELPER_PLACE,
    'New-Item -ItemType Directory -Force -Path $folder | Out-Null',
    // Administrators and SYSTEM may change it; users may read and run it, and nothing is inherited from above.
    "& icacls.exe $folder /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null",
    "if ($LASTEXITCODE -ne 0) { throw 'The helper folder could not be protected.' }",
    `Stop-ScheduledTask -TaskName ${quote(TASK_NAME)} -ErrorAction SilentlyContinue`, STOP_HELPER, STOP_LEGACY,
    `Copy-Item -LiteralPath ${quote(helper)} -Destination $target -Force`,
    `if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne ${quote(sha256.toUpperCase())}) { Remove-Item -LiteralPath $target -Force; throw 'The helper changed before it could be copied, so nothing was set up.' }`,
    `$action = New-ScheduledTaskAction -Execute $target -Argument ${quote(inputPipeName(user.split('\\').pop() ?? user))}`,
    `$trigger = New-ScheduledTaskTrigger -AtLogOn -User ${quote(user)}`,
    `$principal = New-ScheduledTaskPrincipal -UserId ${quote(user)} -LogonType Interactive -RunLevel Highest`,
    '$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries',
    `Register-ScheduledTask -TaskName ${quote(TASK_NAME)} -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null`,
  ].join('\n');
}
const UNREGISTER = `Unregister-ScheduledTask -TaskName ${quote(TASK_NAME)} -Confirm:$false -ErrorAction SilentlyContinue`;
/**
 * Removes the task, ends the helper and deletes its folder (and a task from before 1.46, which ran Trace itself). Ends
 * with `exit 0`: PowerShell's exit code is otherwise whether the last command succeeded, so a folder that was never made
 * (set up before 1.46) failed the removal with code 1 although nothing was left. A real error stops it before (`Stop`).
 */
export const removeTaskScript = () => ["$ErrorActionPreference = 'Stop'", UNREGISTER, ...HELPER_PLACE, STOP_HELPER, STOP_LEGACY, 'Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue', 'exit 0'].join('\n');
/**
 * Replaces the old relay (a task from before 1.46 that runs Trace itself as administrator) with the protected helper. If
 * that fails, the old task is removed in the same run (its folder is kept: the error is noted there), so with the one
 * permission prompt it never stays set up.
 */
export function replaceLegacyScript(helper: string, sha256: string, user: string) {
  return ['try {', registerTaskScript(helper, sha256, user), '} catch {', '  $failure = $_', `  try { ${UNREGISTER}; ${STOP_LEGACY} } catch { }`, '  throw $failure', '}'].join('\n');
}
/** The helper this Trace ships (dist-electron/native, built by scripts/build-jobs-helper.cjs) and its SHA-256, or null. */
export function shippedHelper(appPath: string): { file: string; sha256: string } | null {
  const file = path.join(appPath, 'dist-electron', 'native', 'trace-input.exe');
  try { return { file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') }; } catch { return null; }
}
/** Whether the protected helper's pipe answers (it accepts and closes at once; nothing is sent). */
export function pipeAnswers(pipe: string, wait = 1500) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(pipe); const timer = setTimeout(() => { socket.destroy(); resolve(false); }, wait);
    socket.on('connect', () => { clearTimeout(timer); socket.end(); resolve(true); }); socket.on('error', () => { clearTimeout(timer); resolve(false); });
  });
}
/** Runs a script as administrator: Windows asks the person first. Its exit code comes back; a refusal fails. */
export function elevatedScript(script: string) {
  return [
    "$ErrorActionPreference = 'Stop'",
    // No progress records: redirected, PowerShell writes them as CLIXML, which read as the error when something failed.
    "$ProgressPreference = 'SilentlyContinue'",
    `$process = Start-Process -FilePath ${quote(POWERSHELL)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',${quote(encode(script))}`,
    'exit $process.ExitCode',
  ].join('\n');
}

/**
 * What Trace does about the administrator side when sharing starts (pure, for tests):
 * - `replace`: none is in Program Files, so a task set up before 1.46 runs Trace itself as administrator, from files
 *   this account can change (the old input relay). This Trace's protected helper takes its place, with Windows' permission.
 * - `off`: the same, but this Trace has no helper to set up: administrator control is turned off.
 * - `update`: the helper set up differs from the one this installed Trace ships (1.53.3).
 * - `none`: the option is off, or the helper is this Trace's.
 */
export function adminPlan(elevated: boolean, shipped: string | null, installed: string | null, packaged: boolean): 'none' | 'replace' | 'off' | 'update' {
  if (!elevated) return 'none';
  if (!installed) return shipped ? 'replace' : 'off';
  return packaged && shipped && installed !== shipped ? 'update' : 'none';
}

/**
 * Settings → Other computers → Share this screen, on Windows: starts the screen service (Trace with --screen-service),
 * registers it to start at sign-in, and has `tailscale serve` pass https://<name>.ts.net/api/screen to it. Off undoes
 * all three (the service sees the switch and quits).
 * With **Also control apps running as administrator**, a scheduled task also starts the protected helper
 * (native/trace-input.c, from Program Files: Windows lets only a program running as administrator control those apps),
 * which presses the keys and moves the mouse for the service; registering and removing the task asks Windows'
 * permission once each, and starting it does not. A task from before 1.46 ran Trace itself instead; it is replaced
 * (settleHelper).
 */
export class ScreenShare {
  /** `outdated`: whether a service that reports this version (none, before 1.27) is not this Trace's. Only an installed Trace says so: a source run beside it must not replace its service. */
  constructor(private root: string, private name: () => string, private runTailscale: RunTailscale, private port = SCREEN_SERVICE_PORT, private run: RunProgram = runProgram, private outdated: (version: string | undefined) => boolean = (version) => app.isPackaged && version !== app.getVersion()) {}
  /** Why the service could not capture the screen when last asked (`verify`); told once per reason through `onProblem`. */
  private problem: string | null = null; onProblem: (message: string) => void = () => {};
  /** Versions of a service already replaced once, so one that comes back the same is not ended every minute. */
  private replaced = new Set<string>();
  get supported() { return process.platform === 'win32'; }
  /**
   * The service runs (Share this screen, or Let my other computers start Trace here with a computer linked): from the
   * install folder, which an installer stops, and only Trace starts it again (main.ts: an install on quit starts Trace after it).
   */
  get shared() { return this.supported && (shareSetting(this.root).enabled || this.starts); }
  /**
   * Let my other computers start Trace here is on and a computer is linked to this one: the service runs for that alone.
   * On unless turned off, so only for an installed Trace on its own data folder, as Open Trace when you sign in: a source
   * run or a smoke test with linked computers must not add a sign-in entry, a Tailscale path or a service (a stand-in for tests).
   */
  startsHere = () => app.isPackaged && !process.env.CODING_HUB_STORAGE_DIR;
  private get starts() { return this.startsHere() && startEnabled(this.root) && linkedHere(this.root); }
  /** Turns Let my other computers start Trace here on or off; the service, its sign-in entry and Tailscale path follow. */
  async setStart(enabled: boolean) {
    saveStartEnabled(this.root, enabled); if (!this.supported) return;
    if (shareSetting(this.root).enabled || this.starts) { await this.ensure(); return; }
    // Neither wanted: the service sees that and quits; nothing starts it at sign-in, and Tailscale passes nothing on.
    this.login(false); await this.runTailscale(['serve', '--https=443', `--set-path=${SCREEN_SERVICE_PATH}`, 'off']).catch(() => {});
  }

  async status(): Promise<ScreenShareStatus> {
    const setting = shareSetting(this.root);
    return { supported: this.supported, enabled: this.supported && setting.enabled, elevated: this.supported && setting.elevated === true, running: this.supported && await this.running(), problem: this.supported && setting.enabled ? this.problem : null };
  }

  /** `elevated` left out keeps what it was. */
  async set(enabled: boolean, elevated?: boolean): Promise<ScreenShareStatus> {
    if (!this.supported) throw new HubError('SCREEN_UNSUPPORTED', 'Trace shares the screen on Windows. On a Mac, turn on System Settings → General → Sharing → Screen Sharing instead.');
    const before = shareSetting(this.root); const admin = elevated ?? before.elevated === true;
    if (enabled) await this.serve();
    // The task first: if Windows' permission is refused, nothing else changes.
    if (admin !== (before.elevated === true)) {
      let script = removeTaskScript();
      if (admin) { const helper = this.helper(); if (!helper) throw new HubError('SCREEN_HELPER', 'This copy of Trace has no administrator helper (it was built without the Windows C++ build tools), so apps running as administrator cannot be controlled.'); script = registerTaskScript(helper.file, helper.sha256, this.user()); }
      await this.elevate(script, admin);
    }
    // Sharing off still leaves the service for starting Trace, when that is on with a computer linked.
    const starts = this.starts; save(this.root, SHARE_FILE, { enabled, ...(admin ? { elevated: true } : {}) }); this.login(enabled || starts);
    // An administrator service from before 1.28.1 holds the screen port: with its option off it quits by itself, and the ordinary one can start.
    // Turned on with the option kept from a setup before 1.46: that is replaced first, as at Trace's start.
    if (enabled) { if (!admin && before.elevated === true && this.outdated((await this.health())?.version)) await this.gone(); if (admin === (before.elevated === true)) await this.settleHelper(); await this.start(); }
    else if (!starts) await this.runTailscale(['serve', '--https=443', `--set-path=${SCREEN_SERVICE_PATH}`, 'off']).catch(() => {});
    // Turned on, or the administrator option changed: does it capture, and is the administrator side there?
    await this.verify();
    return this.status();
  }

  /**
   * When Trace starts: the service runs again (an update closes it), and the Tailscale path is put back if it went. The
   * screen is shared before the administrator side is settled: that may wait up to 2 minutes on Windows' prompt, with
   * nobody there after an update. Its task runs after, so the old relay is never started before it is replaced.
   */
  async ensure() {
    const setting = shareSetting(this.root); if (!this.supported) return;
    // Only to start Trace for a linked computer: the service, its sign-in entry and its path; nothing about the screen.
    if (!setting.enabled) { if (this.starts) { this.login(true); await this.serve().catch(() => {}); await this.start(false); } return; }
    this.login(true); await this.serve().catch(() => {}); await this.start(false); await this.settleHelper();
    if (shareSetting(this.root).elevated === true) await this.startInput();
    await this.verify();
  }

  /**
   * Before the task is run (adminPlan):
   * - An update never touches the helper in Program Files (only an administrator may), so one that differs from the
   *   helper this Trace ships is set up again, with Windows' permission: 1.53.2's helper opens no console window, but the
   *   copy set up before it kept doing so. Asked once for each shipped helper while Trace runs; a refusal keeps the old
   *   helper, which still works, and is said.
   * - The old relay (a task from before 1.46 that runs Trace itself as administrator, from files this account can
   *   change, so any program running as this user could have Windows run its code as administrator) is never used
   *   again: the protected helper replaces it in the same way, with one prompt. With no helper in this Trace, that one
   *   prompt removes the old task instead; a replacement that fails removes it in the same run. Either way
   *   administrator control is turned off here (that task's Trace then quits at once), and the person is told once how
   *   to turn it back on. When Windows' permission is refused (or not given in time), Trace tries to delete the task
   *   itself and, if it cannot, says in the same message how to.
   * Two at once (Trace's start and Tailscale coming back) share one run, so Windows asks once.
   */
  private settling: Promise<void> | null = null;
  private settleHelper() { return this.settling ??= this.settle().finally(() => { this.settling = null; }); }
  private async settle() {
    const setting = shareSetting(this.root); const helper = this.helper();
    const plan = adminPlan(setting.elevated === true, helper?.sha256 ?? null, this.installedHelper(), app.isPackaged);
    if (plan === 'none') return;
    if (plan === 'update') {
      if (this.replaced.has(`helper ${helper!.sha256}`)) return; this.replaced.add(`helper ${helper!.sha256}`);
      try { await this.elevate(registerTaskScript(helper!.file, helper!.sha256, this.user()), true); }
      catch (error) { try { this.onProblem(`Trace could not update the part of it that controls apps running as administrator, so the older one keeps running. ${(error as Error).message}`); } catch { /* Telling the person must not stop sharing. */ } }
      return;
    }
    let why = 'This copy of Trace has no administrator helper to set up instead (it was built without the Windows C++ build tools).'; let removed = true;
    try { await this.elevate(plan === 'replace' ? replaceLegacyScript(helper!.file, helper!.sha256, this.user()) : removeTaskScript(), plan === 'replace'); if (plan === 'replace') return; }
    catch (error) {
      if (plan === 'replace') why = (error as Error).message;
      // No step noted that it ran as administrator (refused, or not answered in time): this user may be allowed to delete it.
      // A task already gone (the step did run as administrator, with no folder to note that in) is removed too; Windows says
      // so in English only, so elsewhere the person is told how to check.
      if (!this.adminRan) { const deleted = await this.run('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F']).catch(() => ({ code: 1, output: '' })); removed = deleted.code === 0 || /cannot find/i.test(deleted.output); }
    }
    save(this.root, SHARE_FILE, { enabled: setting.enabled });
    const left = removed ? '' : ` Its task could not be removed, so “${TASK_NAME}” may still start that older part as administrator when you sign in: open Task Scheduler as administrator and delete that task.`;
    try { this.onProblem(`Trace no longer uses the older part of it that controlled apps running as administrator, because it ran from files your account can change. Its replacement could not be set up: ${why} So apps running as administrator are no longer controlled from other computers.${left} To control them again, turn “Also control apps running as administrator” on under Settings → Other computers, and choose Yes when Windows asks.`); } catch { /* Telling the person must not stop sharing. */ }
  }

  /**
   * Asks the running service to capture the screen once (nobody is shown as watching) and keeps why it could not. A
   * service from before 1.27 has no such check: nothing is known, and nothing is reported. With the administrator
   * option on, a screen that is captured but whose administrator side is not running is a problem too.
   */
  async verify(): Promise<string | null> {
    const setting = shareSetting(this.root); const token = localScreenToken(this.root); if (!this.supported || !setting.enabled || !token) return this.problem = null;
    const answer = await new Promise<{ ok?: unknown; error?: unknown } | null>((resolve) => {
      const request = http.request({ host: '127.0.0.1', port: this.port, path: '/check', method: 'POST', timeout: 30000, headers: { Authorization: `Bearer ${token}` } }, (response) => {
        let body = ''; response.setEncoding('utf8'); response.on('data', (chunk: string) => { if (body.length < 4096) body += chunk; });
        response.on('end', () => { if (response.statusCode !== 200) { resolve(null); return; } try { resolve(JSON.parse(body) as { ok?: unknown; error?: unknown }); } catch { resolve(null); } });
      });
      request.on('error', () => resolve(null)); request.on('timeout', () => { request.destroy(); resolve(null); }); request.end();
    });
    const before = this.problem;
    this.problem = answer && answer.ok === false ? `This computer’s screen cannot be shared: ${typeof answer.error === 'string' && answer.error ? answer.error.slice(0, 300) : 'the screen could not be captured'}. Turn “Share this screen” off and on again under Settings → Other computers.`
      : setting.elevated && !(await this.pipeAnswers(this.pipe)) ? 'This computer’s screen is shared, but apps running as administrator cannot be controlled: the part of Trace that runs as administrator is not running. Turn “Also control apps running as administrator” off and on again under Settings → Other computers.' : null;
    if (this.problem && this.problem !== before) try { this.onProblem(this.problem); } catch { /* Telling the person must not stop the check. */ }
    return this.problem;
  }

  /**
   * While Trace is open: starts the service again if it has gone (a crash it could not restart itself from, or someone
   * ended it), so sharing that is on stays on. Returns a function that stops watching.
   */
  watch(every = WATCH_MS) {
    let checking = false;
    const timer = setInterval(() => {
      if (checking || !this.supported || !this.shared) return; checking = true;
      // For starting Trace only, set up in full once it is not running: so the first computer linked starts it within a minute.
      void (shareSetting(this.root).enabled ? this.start() : this.running().then((running) => running ? undefined : this.ensure())).catch(() => {}).finally(() => { checking = false; });
    }, every);
    timer.unref?.(); return () => clearInterval(timer);
  }

  /** The service's answer to /health (`version` from 1.27), or null when none answers. */
  private health(port = this.port) {
    return new Promise<{ version?: string } | null>((resolve) => {
      const request = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1500 }, (response) => {
        let body = ''; response.setEncoding('utf8'); response.on('data', (chunk: string) => { if (body.length < 4096) body += chunk; });
        response.on('end', () => { if (response.statusCode !== 200) { resolve(null); return; } try { const version = (JSON.parse(body) as { version?: unknown }).version; resolve(typeof version === 'string' ? { version } : {}); } catch { resolve({}); } });
      });
      request.on('error', () => resolve(null)); request.on('timeout', () => { request.destroy(); resolve(null); });
    });
  }
  private async running() { return (await this.health()) !== null; }
  /** Waits for whatever answers on a port to quit (it saw the switch, or its task was ended). */
  private async gone(port = this.port) { for (let waited = 0; waited < GIVE_WAY_MS && await this.health(port); waited += 250) await new Promise((resolve) => setTimeout(resolve, 250)); }
  /** `input` false: only the ordinary service (ensure runs the administrator side after settling it). */
  private async start(input = true) {
    const elevated = shareSetting(this.root).elevated === true; const health = await this.health();
    // A service from another version of Trace: an update replaced Trace's files under it, and it can no longer capture
    // the screen though it still answers. The ordinary one is closed by the update, and from 1.27 makes way by itself.
    // One started by the task (up to 1.28.0 the whole service ran as administrator, on this port) is not closed by an
    // update: its task is ended (this user may end their own task without Windows asking), once for each version.
    if (health && elevated && this.outdated(health.version) && !this.replaced.has(health.version ?? '')) { this.replaced.add(health.version ?? ''); await this.run('schtasks.exe', ['/End', '/TN', TASK_NAME]); await this.gone(); }
    if (!(health && await this.running())) {
      spawn(process.execPath, this.args(false), { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      for (let i = 0; i < 40 && !(await this.running()); i++) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (elevated && input) await this.startInput();
  }
  /** The protected helper: its task starts it (no prompt; the task was registered with permission) when its pipe does not answer. */
  private async startInput() {
    if (await this.pipeAnswers(this.pipe)) return;
    const result = await this.run('schtasks.exe', ['/Run', '/TN', TASK_NAME]);
    if (result.code !== 0) throw new HubError('SCREEN_TASK', `The part of Trace that controls apps running as administrator could not be started (${result.output.trim() || `schtasks ${result.code}`}). Turn “Also control apps running as administrator” off and on again.`);
    for (let i = 0; i < 40 && !(await this.pipeAnswers(this.pipe, 250)); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  /** The protected helper's pipe for this Windows user, and how it is asked (a stand-in for tests). */
  pipe = inputPipePath(os.userInfo().username); pipeAnswers = pipeAnswers;
  /** The helper this Trace ships, set up in Program Files when the option is turned on (a stand-in for tests). */
  helper = () => shippedHelper(app.getAppPath());
  /** The SHA-256 of the helper set up in Program Files (users may read it), or null when none is (a stand-in for tests). */
  installedHelper = () => { try { return createHash('sha256').update(fs.readFileSync(path.join(this.helperFolder(), 'trace-input.exe'))).digest('hex'); } catch { return null; } };
  /** Program Files\Trace Input, where the protected helper is set up (for tests, another folder). */
  helperFolder = () => path.join(process.env.ProgramFiles ?? 'C:\\Program Files', INPUT_HELPER_FOLDER);
  /** What the administrator step with this id kept as its error (notedScript), or ''. */
  adminError = (run: string) => {
    try {
      const [id, ...rest] = fs.readFileSync(path.join(this.helperFolder(), ADMIN_ERROR_FILE), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
      return id?.trim() === run ? rest.join(' ').trim() : '';
    } catch { return ''; }
  };
  /** Whether the last administrator step ran and noted its error (so it got past Windows' prompt). */
  private adminRan = false;
  private async elevate(script: string, adding: boolean) {
    const run = randomUUID(); this.adminRan = false;
    const result = await this.run(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encode(elevatedScript(notedScript(script, run)))]);
    if (result.code === 0) return;
    // Trace stopped waiting; a prompt still open may yet be answered, so whether it changed is checked again by turning the option on or off.
    if (result.timedOut) throw new HubError('SCREEN_ELEVATE', `Windows’ permission prompt was not answered within ${RUN_TIMEOUT / 60000} minutes, so Trace stopped waiting. It may be behind other windows or flashing on the taskbar: close it, then try again and choose Yes.`);
    const noted = this.adminError(run); this.adminRan = noted !== ''; const said = noted || powershellText(result.output); const refused = /cancel/i.test(said);
    throw new HubError('SCREEN_ELEVATE', refused
      ? `Windows did not give permission, so ${adding ? 'apps running as administrator still cannot be controlled' : 'the administrator screen service is still set up'}. Try again and choose Yes when Windows asks.`
      : `Windows could not ${adding ? 'set up' : 'remove'} the administrator screen service (${said.split('\n')[0]?.slice(0, 300) || `code ${result.code}`}).`);
  }
  /** This Windows user, as the task names them (DOMAIN\name), so it runs for them even if another account approved it. */
  private user() { const name = os.userInfo().username; return process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${name}` : name; }
  private args(elevated: boolean) { return [...(app.isPackaged ? [] : [app.getAppPath()]), '--screen-service', `--storage=${this.root}`, `--name=${this.name()}`, ...(elevated ? ['--elevated'] : [])]; }
  /** The sign-in entry starts the service; the task starts its administrator side beside it. */
  private login(enabled: boolean) { app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: this.args(false), name: LOGIN_NAME }); }
  private async serve() {
    try { await this.runTailscale(['serve', '--bg', '--https=443', `--set-path=${SCREEN_SERVICE_PATH}`, `http://127.0.0.1:${this.port}`]); }
    catch (error) { throw new HubError('SCREEN_TAILSCALE', `Tailscale could not pass the screen on (${(error as Error).message}). Set up Phone access with Tailscale HTTPS above first.`); }
  }
}
