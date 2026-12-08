import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const login: { openAtLogin: boolean; args: string[] }[] = [];
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '1.27.0', getAppPath: () => '', setLoginItemSettings: (settings: { openAtLogin: boolean; args: string[] }) => login.push(settings) } }));
const { ADMIN_ERROR_FILE, adminPlan, commandLine, elevatedScript, notedScript, powershellText, registerTaskScript, removeTaskScript, replaceLegacyScript, ScreenShare, STOP_LEGACY, TASK_NAME } = await import('./screen-share');
const { SHARE_FILE } = await import('./screen-service-server');
const { POWERSHELL } = await import('./screen-input');

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const item of cleanup.splice(0).reverse()) await item(); login.length = 0; });
const decode = (args: string[]) => Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
const freePort = () => new Promise<number>((resolve) => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address() as net.AddressInfo; server.close(() => resolve(port)); }); });

const stop = (server: http.Server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
const health = async (port: number, version: string) => {
  const server = http.createServer((_request, response) => { response.writeHead(200); response.end(JSON.stringify(version ? { ok: true, version } : { ok: true })); });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve)); cleanup.push(() => stop(server)); return server;
};
/**
 * A ScreenShare on Windows terms, with PowerShell and schtasks stood in for. The ordinary service (a health page) runs,
 * as the sign-in entry starts it; schtasks /Run starts the administrator side (another health page), and /End ends what
 * the task started.
 * `left`: instead, a whole service the task started as administrator, as up to 1.28.0, answering with that version ("" for
 * one from before it told its version); once it is ended the ordinary one starts. `installed`: the helper in Program
 * Files (null: none, a setup from before 1.46). `shipped`: false for a Trace built without the helper.
 */
async function share(options: { delay?: number; undeletable?: boolean; gone?: boolean; refuse?: boolean; left?: string; installed?: string | null; shipped?: boolean; fail?: { code: number; output: string; timedOut?: boolean } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-share-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const port = await freePort(); const calls: { file: string; args: string[] }[] = [];
  let whole: http.Server | null = options.left !== undefined ? await health(port, options.left) : null; if (!whole) await health(port, '1.27.0');
  let piped = false;
  const run = async (file: string, args: string[]) => {
    calls.push({ file, args });
    if (file === POWERSHELL && options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay));
    if (file === POWERSHELL && options.fail) return options.fail;
    if (file === POWERSHELL && options.refuse) return { code: 1, output: 'Start-Process : This command cannot be run due to the error: The operation was canceled by the user.' };
    if (file === 'schtasks.exe' && args[0] === '/Delete' && options.undeletable) return { code: 1, output: options.gone ? 'ERROR: The system cannot find the file specified.' : 'ERROR: Access is denied.' };
    if (file === 'schtasks.exe' && args[0] === '/End') { piped = false; if (whole) { await stop(whole); whole = null; await health(port, '1.27.0'); } }
    // The task runs the protected helper (1.46), which answers on its pipe.
    if (file === 'schtasks.exe' && args[0] === '/Run' && !whole) piped = true;
    return { code: 0, output: '' };
  };
  const screen = new ScreenShare(root, () => 'Obsidian-Halo', async () => '', port, run);
  Object.defineProperty(screen, 'supported', { get: () => true });
  screen.pipeAnswers = async () => piped; screen.helper = () => options.shipped === false ? null : ({ file: 'C:\\Trace\\resources\\app\\dist-electron\\native\\trace-input.exe', sha256: 'ab12' });
  // The helper set up in Program Files: by default this Trace's own (never the real one on the computer running the tests).
  screen.installedHelper = () => options.installed === undefined ? 'ab12' : options.installed;
  return { screen, root, calls, setting: () => JSON.parse(fs.readFileSync(path.join(root, SHARE_FILE), 'utf8')) };
}

describe('sharing the screen as administrator', () => {
  it('asks the service whether it can capture, and says once why it cannot', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-share-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const port = await freePort(); let answer: unknown = { ok: false, error: 'Could not start video source' }; const asked: (string | undefined)[] = [];
    const server = http.createServer((request, response) => { if (request.url === '/check') asked.push(request.headers.authorization); response.writeHead(200); response.end(JSON.stringify(request.url === '/check' ? answer : { ok: true, version: '1.27.0' })); });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve)); cleanup.push(() => stop(server));
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true })); fs.writeFileSync(path.join(root, 'screen-service-local.json'), JSON.stringify({ token: 't'.repeat(43) }));
    const screen = new ScreenShare(root, () => 'Obsidian-Halo', async () => '', port, async () => ({ code: 0, output: '' })); Object.defineProperty(screen, 'supported', { get: () => true });
    let piped = true; screen.pipeAnswers = async () => piped; screen.installedHelper = () => 'ab12'; screen.helper = () => ({ file: 'trace-input.exe', sha256: 'ab12' });
    const told: string[] = []; screen.onProblem = (message) => told.push(message);
    await screen.ensure();
    // Trace's own key is what it asks with. The capture is the ordinary service's, so the reason does not send the person to the administrator option.
    expect(asked).toEqual([`Bearer ${'t'.repeat(43)}`]);
    expect(told).toHaveLength(1); expect(told[0]).toContain('Could not start video source'); expect(told[0]).toContain('Share this screen'); expect(told[0]).not.toContain('administrator');
    expect((await screen.status()).problem).toBe(told[0]);
    // The same reason again is not said again; once it captures, the problem is gone.
    await screen.verify(); expect(told).toHaveLength(1);
    answer = { ok: true }; expect(await screen.verify()).toBeNull(); expect((await screen.status()).problem).toBeNull();
    // Captured, but the administrator side is gone: said too, and it names its option. Without the option it is no problem.
    piped = false; expect(await screen.verify()).toContain('apps running as administrator cannot be controlled'); expect(told).toHaveLength(2); expect(told[1]).toContain('Also control apps running as administrator');
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true })); expect(await screen.verify()).toBeNull();
  });

  it('replaces what an update left running as administrator, once, and leaves this version\'s alone', async () => {
    // Up to 1.28.0 the task ran the whole service: it is ended, the ordinary one takes its place, and the task is run again for the administrator side.
    for (const left of ['1.24.2', '']) {
      const { screen, root, calls } = await share({ left }); fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
      await screen.ensure();
      // No permission is asked (no PowerShell).
      expect(calls.filter((call) => call.file === 'schtasks.exe').map((call) => call.args[0])).toEqual(['/End', '/Run']); expect(calls.some((call) => call.file === POWERSHELL)).toBe(false);
      expect((await screen.status()).running).toBe(true); expect((await screen.status()).problem).toBeNull();
      await screen.ensure(); expect(calls.filter((call) => call.file === 'schtasks.exe')).toHaveLength(2);
    }
    // Not there at all (it was ended, or has not started since sign-in): the task is run, nothing is ended.
    const absent = await share(); fs.writeFileSync(path.join(absent.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    await absent.screen.ensure(); expect(absent.calls.filter((call) => call.file === 'schtasks.exe').map((call) => call.args)).toEqual([['/Run', '/TN', TASK_NAME]]);
    // Without the option, the ordinary service is closed by the update itself; Trace has no task to end or run for it.
    const ordinary = await share({ left: '1.24.2' }); fs.writeFileSync(path.join(ordinary.root, SHARE_FILE), JSON.stringify({ enabled: true }));
    await ordinary.screen.ensure(); expect(ordinary.calls.filter((call) => call.file === 'schtasks.exe')).toEqual([]);
  });

  it('sets up the helper again, with permission, when an update ships a different one, once, and says so if refused', async () => {
    const elevations = (calls: { file: string }[]) => calls.filter((call) => call.file === POWERSHELL).length;
    // The helper in Program Files is an older one (before 1.53.2 it opened a console window): replaced before the task runs it.
    const old = await share({ installed: 'cd34' }); fs.writeFileSync(path.join(old.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    await old.screen.ensure();
    const registered = Buffer.from(/'-EncodedCommand','([^']+)'/.exec(decode(old.calls.find((call) => call.file === POWERSHELL)!.args))![1], 'base64').toString('utf16le');
    expect(registered).toContain('Copy-Item'); expect(registered).toContain("Hash -ne 'AB12'");
    expect(old.calls.map((call) => call.file === 'schtasks.exe' ? call.args[0] : call.file)).toEqual([POWERSHELL, '/Run']);
    // Asked once while Trace runs: started again (Tailscale came back), it is not asked again.
    await old.screen.ensure(); expect(elevations(old.calls)).toBe(1);
    // The same helper, or the option off: nothing is asked.
    for (const [installed, elevated] of [['ab12', true], ['cd34', false], [null, false]] as const) {
      const other = await share({ installed }); fs.writeFileSync(path.join(other.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated }));
      await other.screen.ensure(); expect(elevations(other.calls)).toBe(0);
    }
    // Refused: the old helper keeps running, and the person is told why it was not replaced.
    const refused = await share({ installed: 'cd34', refuse: true }); fs.writeFileSync(path.join(refused.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    const told: string[] = []; refused.screen.onProblem = (message) => told.push(message);
    await refused.screen.ensure(); expect(told[0]).toMatch(/could not update .* did not give permission/s);
    expect(refused.calls.some((call) => call.file === 'schtasks.exe' && call.args[0] === '/Run')).toBe(true); expect(refused.setting()).toEqual({ enabled: true, elevated: true });
  });

  it('decides what to do about the administrator side: replace the old relay, turn it off, update the helper, or nothing', () => {
    // A setup from before 1.46 (no helper in Program Files) is replaced when this Trace has a helper, else turned off; source runs too.
    expect(adminPlan(true, 'ab12', null, true)).toBe('replace'); expect(adminPlan(true, 'ab12', null, false)).toBe('replace');
    expect(adminPlan(true, null, null, true)).toBe('off');
    // A different helper is updated only by an installed Trace; the same one, or the option off, needs nothing.
    expect(adminPlan(true, 'ab12', 'cd34', true)).toBe('update'); expect(adminPlan(true, 'ab12', 'cd34', false)).toBe('none');
    expect(adminPlan(true, null, 'cd34', true)).toBe('none'); expect(adminPlan(true, 'ab12', 'ab12', true)).toBe('none');
    for (const installed of [null, 'cd34']) expect(adminPlan(false, 'ab12', installed, true)).toBe('none');
  });

  it('replaces the old relay (a setup from before 1.46) with the protected helper at start, asking Windows once', async () => {
    const legacy = await share({ installed: null }); fs.writeFileSync(path.join(legacy.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    const told: string[] = []; legacy.screen.onProblem = (message) => told.push(message);
    await legacy.screen.ensure();
    const registered = Buffer.from(/'-EncodedCommand','([^']+)'/.exec(decode(legacy.calls.find((call) => call.file === POWERSHELL)!.args))![1], 'base64').toString('utf16le');
    // The old relay's Trace, running as administrator, is ended; the task now runs the helper copied into Program Files.
    expect(registered).toContain(STOP_LEGACY); expect(registered).toContain('Copy-Item'); expect(registered).toContain("Hash -ne 'AB12'");
    expect(legacy.calls.map((call) => call.file === 'schtasks.exe' ? call.args[0] : call.file)).toEqual([POWERSHELL, '/Run']);
    expect(legacy.setting()).toEqual({ enabled: true, elevated: true }); expect(told).toEqual([]);
    // Turning sharing on with the option kept from such a setup replaces it the same way.
    const kept = await share({ installed: null }); fs.writeFileSync(path.join(kept.root, SHARE_FILE), JSON.stringify({ enabled: false, elevated: true }));
    await kept.screen.set(true); expect(kept.calls.filter((call) => call.file === POWERSHELL)).toHaveLength(1); expect(kept.calls.at(-1)!.args[0]).toBe('/Run');
  });

  it('turns administrator control off, and says once how to turn it on, when the old relay cannot be replaced', async () => {
    for (const options of [{ refuse: true }, { shipped: false }]) {
      const legacy = await share({ installed: null, ...options }); fs.writeFileSync(path.join(legacy.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
      const told: string[] = []; legacy.screen.onProblem = (message) => told.push(message);
      await legacy.screen.ensure();
      // Never run again: the option is off, so its task's Trace quits at once, and the task is not run.
      expect(legacy.setting()).toEqual({ enabled: true }); expect(legacy.calls.some((call) => call.file === 'schtasks.exe' && call.args[0] === '/Run')).toBe(false);
      // Before, the old task stayed registered and ran Trace as administrator at every sign-in. Now the one prompt
      // removes it (with no helper to set up), or, refused, Trace deletes it itself.
      const prompts = legacy.calls.filter((call) => call.file === POWERSHELL); expect(prompts).toHaveLength(1);
      const script = Buffer.from(/'-EncodedCommand','([^']+)'/.exec(decode(prompts[0].args))![1], 'base64').toString('utf16le');
      expect(script).toContain(`Unregister-ScheduledTask -TaskName '${TASK_NAME}'`); expect(script).toContain(STOP_LEGACY);
      expect(legacy.calls.some((call) => call.file === 'schtasks.exe' && call.args[0] === '/Delete')).toBe(options.refuse === true);
      expect(told).toHaveLength(1); expect(told[0]).toContain('no longer uses the older part'); expect(told[0]).toContain('turn “Also control apps running as administrator” on under Settings → Other computers');
      expect(told[0]).toContain(options.refuse ? 'did not give permission' : 'no administrator helper'); expect(told[0]).not.toContain('Task Scheduler');
      expect((await legacy.screen.status()).elevated).toBe(false);
      // Started again: nothing more is asked or said.
      const asked = legacy.calls.length; await legacy.screen.ensure(); expect(legacy.calls.slice(asked).some((call) => call.file === POWERSHELL)).toBe(false); expect(told).toHaveLength(1);
    }
    // Refused, and this user may not delete the task either: the one message says exactly how to.
    const stuck = await share({ installed: null, refuse: true, undeletable: true }); fs.writeFileSync(path.join(stuck.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    const told: string[] = []; stuck.screen.onProblem = (message) => told.push(message);
    await stuck.screen.ensure(); expect(told).toHaveLength(1); expect(told[0]).toContain(`“${TASK_NAME}” may still start`); expect(told[0]).toContain('open Task Scheduler as administrator and delete that task');
    // A task already gone is not reported as left behind.
    const gone = await share({ installed: null, refuse: true, undeletable: true, gone: true }); fs.writeFileSync(path.join(gone.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    const goneTold: string[] = []; gone.screen.onProblem = (message) => goneTold.push(message);
    await gone.screen.ensure(); expect(goneTold).toHaveLength(1); expect(goneTold[0]).not.toContain('Task Scheduler');
    // A replacement that fails once it runs as administrator removes the old task in the same run.
    const script = replaceLegacyScript('C:\\Trace\\trace-input.exe', 'ab12', 'PC\\me'); const failed = script.slice(script.indexOf('\n} catch {'));
    expect(script.startsWith('try {')).toBe(true); expect(failed).toContain(`Unregister-ScheduledTask -TaskName '${TASK_NAME}'`); expect(failed).toContain(STOP_LEGACY); expect(failed).toContain('throw $failure');
  });

  it('shares the screen before asking Windows about the administrator side, and asks once when two starts overlap', async () => {
    // Windows' prompt takes a while to answer, so the two starts overlap on it.
    const legacy = await share({ installed: null, delay: 300 }); fs.writeFileSync(path.join(legacy.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    const screen = legacy.screen as unknown as { start: (input?: boolean) => Promise<void> }; const start = screen.start.bind(screen);
    screen.start = async (input) => { legacy.calls.push({ file: 'start', args: [String(input)] }); await start(input); };
    await Promise.all([legacy.screen.ensure(), legacy.screen.ensure()]);
    // Before, the prompt (up to 2 minutes, nobody there after an update) came first and sharing waited for it.
    expect(legacy.calls.findIndex((call) => call.file === 'start')).toBeLessThan(legacy.calls.findIndex((call) => call.file === POWERSHELL));
    expect(legacy.calls.filter((call) => call.file === POWERSHELL)).toHaveLength(1);
  });

  it('registers a task for this user, with their highest rights, never stopped for running long, that runs the protected helper', () => {
    const script = registerTaskScript('C:\\Users\\o\'neil\\AppData\\Local\\Programs\\Trace\\resources\\app\\dist-electron\\native\\trace-input.exe', 'ab12', 'PC\\o\'neil');
    // Copied into Program Files\Trace Input (administrators only), checked against the hash measured before Windows asked, and run from there.
    expect(script).toContain("$folder = Join-Path $env:ProgramFiles 'Trace Input'"); expect(script).toContain("/inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX'");
    expect(script).toContain("Copy-Item -LiteralPath 'C:\\Users\\o''neil\\AppData\\Local\\Programs\\Trace\\resources\\app\\dist-electron\\native\\trace-input.exe' -Destination $target -Force");
    expect(script).toContain("-Algorithm SHA256).Hash -ne 'AB12'"); expect(script.indexOf('Get-FileHash')).toBeLessThan(script.indexOf('Register-ScheduledTask'));
    expect(script).toContain("New-ScheduledTaskAction -Execute $target -Argument 'o_neil'"); expect(script).not.toContain('Trace.exe');
    expect(removeTaskScript()).toContain('Remove-Item -LiteralPath $folder -Recurse -Force');
    // Both end a Trace that a task from before 1.46 runs as administrator (the old relay), whatever its program's name.
    expect(script).toContain(STOP_LEGACY); expect(removeTaskScript()).toContain(STOP_LEGACY); expect(STOP_LEGACY).toContain("-like '*--elevated*'");
    expect(script).toContain("-AtLogOn -User 'PC\\o''neil'"); expect(script).toContain('-LogonType Interactive -RunLevel Highest');
    expect(script).toContain('-ExecutionTimeLimit ([TimeSpan]::Zero)'); expect(script).toContain('-RestartCount 3');
    expect(script).toContain(`-TaskName '${TASK_NAME}'`); expect(removeTaskScript()).toContain(`Unregister-ScheduledTask -TaskName '${TASK_NAME}'`);
    expect(commandLine(['a b', 'c'])).toBe('"a b" "c"');
    // A data folder at a drive root: its backslash is doubled so it does not escape the closing quote.
    expect(commandLine(['--storage=D:\\', '--elevated'])).toBe('"--storage=D:\\\\" "--elevated"'); expect(commandLine(['C:\\x\\y'])).toBe('"C:\\x\\y"');
    // Run as administrator: Windows asks; the inner script goes encoded, so nothing in it needs quoting again.
    const outer = elevatedScript('Write-Output 1'); expect(outer).toContain('-Verb RunAs');
    // Windows PowerShell by its full path, never a bare name found in the current folder or on PATH.
    expect(POWERSHELL).toMatch(/^[A-Za-z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i); expect(outer).toContain(`Start-Process -FilePath '${POWERSHELL}'`); expect(outer).toContain('exit $process.ExitCode');
    expect(Buffer.from(/'-EncodedCommand','([^']+)'/.exec(outer)![1], 'base64').toString('utf16le')).toBe('Write-Output 1');
  });

  it.runIf(process.platform === 'win32')('builds a command line Windows splits back into the same arguments, even after a drive root', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argv-')); cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const script = path.join(dir, 'argv.js'); fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    const args = ['--screen-service', '--storage=D:\\', '--name=Obsidian Halo', '--storage=C:\\Users\\a b\\data', '--elevated'];
    // Verbatim: the arguments go to Windows exactly as commandLine wrote them (argv0 without the space in Program Files).
    // spawnSync, whose options type has windowsVerbatimArguments (execFileSync passes it through, but its type omits it).
    const run = spawnSync(process.execPath, [`"${script}"`, commandLine(args)], { encoding: 'utf8', windowsVerbatimArguments: true, argv0: 'node' });
    expect(run.status).toBe(0); expect(JSON.parse(run.stdout)).toEqual(args);
  });
  it.runIf(process.platform === 'win32')('writes scripts PowerShell can read (parsed only, not run)', () => {
    for (const script of [registerTaskScript('C:\\Trace\\resources\\app\\dist-electron\\native\\trace-input.exe', 'ab12', 'PC\\me'), removeTaskScript(), elevatedScript(notedScript(removeTaskScript(), 'run-1'))]) {
      const check = `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(script, 'utf16le').toString('base64')}')), [ref]$null, [ref]$errors); $errors.Count`;
      expect(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', check], { encoding: 'utf8' }).trim()).toBe('0');
    }
  }, 60000);
  it.runIf(process.platform === 'win32')('removes with success when there was nothing to remove (a setup from before 1.46 has no helper folder)', () => {
    // Run, not elevated, against a folder and task that do not exist, so a real helper is never touched.
    const missing = path.join(os.tmpdir(), `trace-input-missing-${process.pid}`);
    const script = removeTaskScript().replace("Join-Path $env:ProgramFiles 'Trace Input'", `'${missing}'`).replace(`'${TASK_NAME}'`, `'Trace test task ${process.pid}'`);
    expect(script).toContain(missing); expect(script).not.toContain(TASK_NAME);
    const run = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' });
    expect(run.status).toBe(0);
  }, 60000);

  it('turning it on registers the task with permission, keeps the sign-in entry for the service, and starts the administrator side through the task', async () => {
    const { screen, calls, setting } = await share();
    const status = await screen.set(true, true);
    expect(status).toMatchObject({ enabled: true, elevated: true, running: true }); expect(setting()).toEqual({ enabled: true, elevated: true });
    const elevate = calls.find((call) => call.file === POWERSHELL)!; expect(decode(elevate.args)).toContain('-Verb RunAs');
    // The task is set up to run the protected helper, copied from this Trace (1.46), not Trace itself.
    const registered = Buffer.from(/'-EncodedCommand','([^']+)'/.exec(decode(elevate.args))![1], 'base64').toString('utf16le'); expect(registered).toContain('trace-input.exe'); expect(registered).toContain("-Hash -ne 'AB12'".replace('-Hash', 'Hash'));
    // The service itself captures, so it still starts at sign-in; the task starts only the side that presses the keys.
    expect(calls.at(-1)).toEqual({ file: 'schtasks.exe', args: ['/Run', '/TN', TASK_NAME] }); expect(login.at(-1)!.openAtLogin).toBe(true); expect(login.at(-1)!.args).not.toContain('--elevated'); expect(status.problem).toBeNull();
    // Already as administrator: turning sharing off and on again asks nothing more.
    const asked = calls.length; await screen.set(false); await screen.set(true);
    expect(calls.slice(asked).some((call) => call.file === POWERSHELL)).toBe(false); expect(setting()).toEqual({ enabled: true, elevated: true });
  });

  it('changes nothing when Windows is refused permission, and says so', async () => {
    const { screen, calls, root } = await share({ refuse: true });
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true }));
    await expect(screen.set(true, true)).rejects.toThrow(/did not give permission/);
    expect(JSON.parse(fs.readFileSync(path.join(root, SHARE_FILE), 'utf8'))).toEqual({ enabled: true }); expect(calls.some((call) => call.file === 'schtasks.exe')).toBe(false);
  });

  it.runIf(process.platform === 'win32')("keeps the administrator step's error with its run id, and reads back only that run's", () => {
    // Run, not elevated, with the helper's folder replaced by a temporary one (Windows sets ProgramFiles itself), so nothing real is touched.
    const files = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-files-')); const folder = path.join(files, 'Trace Input'); fs.mkdirSync(folder); cleanup.push(() => fs.rmSync(files, { recursive: true, force: true }));
    const script = notedScript("$ErrorActionPreference = 'Stop'\nthrow 'The helper changed before it could be copied, so nothing was set up.'", 'run-7').replace("Join-Path $env:ProgramFiles 'Trace Input'", `'${folder}'`);
    expect(script).toContain(folder);
    const powershell = () => spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' });
    expect(powershell().status).toBe(1);
    const screen = new ScreenShare(files, () => 'pc', async () => ({ code: 0, output: '' }) as never); screen.helperFolder = () => folder;
    expect(screen.adminError('run-7')).toBe('The helper changed before it could be copied, so nothing was set up.');
    expect(screen.adminError('run-8')).toBe('');
    // Without the folder (a removal deleted it) nothing is written, and the exit code still says it failed.
    fs.rmSync(folder, { recursive: true });
    expect(powershell().status).toBe(1); expect(fs.existsSync(path.join(folder, ADMIN_ERROR_FILE))).toBe(false);
  }, 60000);
  it("says the administrator step's own error when it kept one", async () => {
    const failed = await share({ fail: { code: 1, output: '' } }); fs.writeFileSync(path.join(failed.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    let asked = ''; failed.screen.adminError = (run: string) => { asked = run; return 'Cannot remove item C:\\Program Files\\Trace Input: Access is denied.'; };
    await expect(failed.screen.set(true, false)).rejects.toThrow('Windows could not remove the administrator screen service (Cannot remove item C:\\Program Files\\Trace Input: Access is denied.).');
    const encoded = Buffer.from(/'-EncodedCommand','([^']+)'/.exec(decode(failed.calls.find((call) => call.file === POWERSHELL)!.args))![1], 'base64').toString('utf16le');
    expect(asked).toMatch(/^[0-9a-f-]{36}$/); expect(encoded).toContain(`'${asked}'`);
  });

  it("says what PowerShell said when the administrator step fails, never its progress records (as Windows printed them)", async () => {
    // The outer PowerShell's own output, redirected: only progress, so the step's exit code is all there is to say.
    const progress = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T><T>System.Object</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparing modules for first use.</AV><AI>0</AI><Nil /><PI>-1</PI><PC>-1</PC><T>Completed</T><SR>-1</SR><SD> </SD></PR></MS></Obj></Objs>';
    expect(powershellText(progress)).toBe('');
    const failed = await share({ fail: { code: 1, output: progress } }); fs.writeFileSync(path.join(failed.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    await expect(failed.screen.set(true, false)).rejects.toThrow('Windows could not remove the administrator screen service (code 1).');
    expect(failed.setting()).toEqual({ enabled: true, elevated: true });
    // An error record is decoded, its first line kept (the rest says where in the script).
    const error = `${progress.replace('</Objs>', '')}<S S="Error">Start-Process : This command cannot be run due to the error: _x0022_Access is denied_x0022_ &amp; more._x000D__x000A_</S><S S="Error">At line:3 char:12_x000D__x000A_</S></Objs>`;
    expect(powershellText(error)).toBe('Start-Process : This command cannot be run due to the error: "Access is denied" & more.\nAt line:3 char:12');
    const denied = await share({ fail: { code: 1, output: error } }); fs.writeFileSync(path.join(denied.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    await expect(denied.screen.set(true, false)).rejects.toThrow('(Start-Process : This command cannot be run due to the error: "Access is denied" & more.)');
    // A refusal inside CLIXML is still a refusal.
    const refused = await share({ fail: { code: 1, output: error.replace('_x0022_Access is denied_x0022_ &amp; more.', 'The operation was canceled by the user.') } }); fs.writeFileSync(path.join(refused.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    await expect(refused.screen.set(true, false)).rejects.toThrow(/did not give permission, so the administrator screen service is still set up/);
    // A prompt nobody answered in time (behind other windows) is said as such.
    const waited = await share({ fail: { code: 1, output: progress, timedOut: true } }); fs.writeFileSync(path.join(waited.root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    await expect(waited.screen.set(true, false)).rejects.toThrow(/not answered within 2 minutes/);
    // The outer script asks for no progress records at all.
    expect(elevatedScript('Write-Output 1')).toContain("$ProgressPreference = 'SilentlyContinue'");
  });

  it('turning only the administrator option off, with sharing on, removes the task and the ordinary service takes over', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-share-')); cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: true, elevated: true }));
    const port = await freePort(); const calls: { file: string; args: string[] }[] = [];
    const health = () => { const server = http.createServer((_request, response) => { response.writeHead(200); response.end('{}'); }); server.listen(port, '127.0.0.1'); return server; };
    // The administrator service runs; removing its task makes it quit (it sees the setting), and the ordinary one starts.
    let running: http.Server | null = health(); cleanup.push(() => { running?.close(); });
    const run = async (file: string, args: string[]) => {
      calls.push({ file, args });
      if (file === POWERSHELL) { running?.close(); running = null; setTimeout(() => { running = health(); }, 300); }
      return { code: 0, output: '' };
    };
    const screen = new ScreenShare(root, () => 'Obsidian-Halo', async () => '', port, run); Object.defineProperty(screen, 'supported', { get: () => true }); screen.installedHelper = () => null;
    expect(await screen.set(true, false)).toMatchObject({ enabled: true, elevated: false, running: true });
    expect(calls).toHaveLength(1); expect(Buffer.from(/'-EncodedCommand','([^']+)'/.exec(decode(calls[0].args))![1], 'base64').toString('utf16le')).toContain('Unregister-ScheduledTask');
    expect(JSON.parse(fs.readFileSync(path.join(root, SHARE_FILE), 'utf8'))).toEqual({ enabled: true }); expect(login.at(-1)!.openAtLogin).toBe(true);
  }, 20000);
  it('turning it off removes the task with permission and brings back the ordinary sign-in entry', async () => {
    const { screen, calls, root, setting } = await share();
    fs.writeFileSync(path.join(root, SHARE_FILE), JSON.stringify({ enabled: false, elevated: true }));
    await screen.set(false, false);
    expect(Buffer.from(/'-EncodedCommand','([^']+)'/.exec(decode(calls[0].args))![1], 'base64').toString('utf16le')).toContain('Unregister-ScheduledTask');
    expect(setting()).toEqual({ enabled: false }); expect(login.at(-1)!.openAtLogin).toBe(false);
  });
});

describe('the service for starting Trace (Let my other computers start Trace here, after 1.63.1)', () => {
  /** With a computer linked here, sharing off, and Tailscale's commands recorded. */
  async function starting() {
    const made = await share(); const served: string[][] = [];
    (made.screen as unknown as { runTailscale: (args: string[]) => Promise<string> }).runTailscale = async (args) => { served.push(args); return ''; };
    fs.writeFileSync(path.join(made.root, 'remote-devices.json'), JSON.stringify([{ id: crypto.randomUUID(), name: 'MacBook', tokenHash: 'a'.repeat(64), createdAt: new Date().toISOString(), lastSeen: null, kind: 'computer' }]));
    fs.writeFileSync(path.join(made.root, SHARE_FILE), JSON.stringify({ enabled: false })); made.screen.startsHere = () => true; return { ...made, served };
  }
  it('runs from sign-in for a linked computer with sharing off, and nothing about the screen is set up', async () => {
    const { screen, calls, served } = await starting();
    await screen.ensure(); expect(login.at(-1)!.openAtLogin).toBe(true); expect(served.at(-1)).toContain('--set-path=/api/screen');
    expect(calls).toEqual([]); expect(screen.shared).toBe(true);
  });
  it('keeps the service when sharing is turned off, and lets it go when starting is turned off too', async () => {
    const { screen, served } = await starting(); fs.writeFileSync(path.join((screen as unknown as { root: string }).root, SHARE_FILE), JSON.stringify({ enabled: true }));
    await screen.set(false); expect(login.at(-1)!.openAtLogin).toBe(true); expect(served.some((args) => args.includes('off'))).toBe(false);
    await screen.setStart(false); expect(login.at(-1)!.openAtLogin).toBe(false); expect(served.at(-1)).toEqual(['serve', '--https=443', '--set-path=/api/screen', 'off']); expect(screen.shared).toBe(false);
    await screen.setStart(true); expect(login.at(-1)!.openAtLogin).toBe(true); expect(served.at(-1)!.slice(0, 4)).toEqual(['serve', '--bg', '--https=443', '--set-path=/api/screen']);
  });
  it('does nothing for starting Trace in a source run or a test on its own data folder', async () => {
    const { screen, served } = await starting(); screen.startsHere = () => false;
    await screen.ensure(); expect(login).toEqual([]); expect(served).toEqual([]); expect(screen.shared).toBe(false);
  });
  it('does nothing for starting Trace while no computer is linked here', async () => {
    const { screen, root, served } = await starting(); fs.writeFileSync(path.join(root, 'remote-devices.json'), '[]');
    await screen.ensure(); expect(login).toEqual([]); expect(served).toEqual([]); expect(screen.shared).toBe(false);
  });
});
