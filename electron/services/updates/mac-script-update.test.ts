import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNewerVersion, latestMacRelease, macUpdateScript, parseMacFeed, runningApp, startMacUpdate } from './mac-script-update';

// Only spawn is replaced (startMacUpdate never runs a real update here); execFileSync stays real for the bash checks.
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), spawn: vi.fn() }));

// A bash that runs scripts as macOS would: on Windows Git Bash at its own path (the first `bash` on PATH can be
// WSL's, which cannot see Windows folders), elsewhere the system's. None found: the checks that run bash are skipped.
const bash = (() => {
  const candidate = process.platform === 'win32' ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).map((root) => path.join(root!, 'Git', 'bin', 'bash.exe')).find((file) => fs.existsSync(file)) : 'bash';
  if (!candidate) return null;
  try { execFileSync(candidate, ['--version']); return candidate; } catch { return null; }
})();

const ARM = 'A'.repeat(86) + '=='; const INTEL = 'B'.repeat(86) + '==';
describe('updating a Mac that cannot update itself', () => {
  it('writes a script that is valid bash, checks the download against the feed before it swaps, and puts the old version back if the new one does not answer', () => {
    const script = macUpdateScript('1.15.0', 47821, { arm64: ARM, x64: INTEL });
    expect(script).toContain('https://github.com/KGeary1995/trace-releases/releases/download/v$V/Trace-$V-macOS-$ARCH.dmg');
    expect(script).toContain(`SHA='${INTEL}'`); expect(script).toContain(`SHA='${ARM}'`);
    expect(script).toContain('openssl dgst -sha512 -binary "$DMG" | base64)" = "$SHA"');
    // main.ts lets jobs start again 15 minutes after the script starts: a slower download must end well before that.
    expect(script).toContain('curl -fsSL --max-time 780 -o "$DMG"');
    // Its log is beside the script, in Trace's own folder: never a fixed name in /tmp, which another account could have made a link.
    expect(script).toContain('exec >>"$(dirname "$0")/trace-update.log" 2>&1'); expect(script).not.toContain('/tmp/trace-update.log');
    expect(script).toContain('http://127.0.0.1:47821/api/hello'); expect(script).toContain('restore "the new app did not answer');
    // The download, checksum, mounting and version check all come before Trace is quit.
    expect(script.indexOf('openssl dgst')).toBeLessThan(script.indexOf('hdiutil attach'));
    expect(script.indexOf('CFBundleShortVersionString')).toBeLessThan(script.indexOf("quit app \"Trace\""));
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-mac-')), 'update.sh'); fs.writeFileSync(file, script);
    try { if (bash) execFileSync(bash, ['-n', file]); } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
    expect(() => macUpdateScript('1.15.0; rm -rf /', 47821, {})).toThrow();
    // A checksum that is not one (an injection attempt) is left out, and the script then stops before anything.
    expect(macUpdateScript('1.15.0', 47821, { x64: "x'; rm -rf / #" })).toContain("SHA=''");
  });
  it('replaces and reopens the Trace.app that is running, wherever it is, and cleans up its download', () => {
    expect(runningApp('/Users/me/Apps/Trace.app/Contents/MacOS/Trace')).toBe('/Users/me/Apps/Trace.app');
    expect(runningApp('/opt/electron/electron')).toBe('/Applications/Trace.app'); expect(runningApp("/Users/me/it's/Trace.app/Contents/MacOS/Trace")).toBe('/Applications/Trace.app');
    const script = macUpdateScript('1.15.0', 47821, { arm64: ARM }, '/Users/me/Apps/Trace.app');
    expect(script).toContain("APP='/Users/me/Apps/Trace.app'"); expect(script).toContain(`trap 'rm -rf "$DMG" "$STAGE"' EXIT`);
    expect(() => macUpdateScript('1.15.0', 47821, {}, "/Applications/x'; rm -rf ~; '.app")).toThrow();
  });
  it('reads the latest version and each chip’s disk image checksum from the Mac update feed, with or without update zips', async () => {
    // As 1.21.0 published it (an unsigned build): disk images only.
    const dmgOnly = `version: 1.21.0\nfiles:\n  - url: Trace-1.21.0-macOS-x64.dmg\n    sha512: ${INTEL}\n    size: 1\n  - url: Trace-1.21.0-macOS-arm64.dmg\n    sha512: ${ARM}\n    size: 2\npath: Trace-1.21.0-macOS-x64.dmg\nsha512: ${INTEL}\n`;
    expect(parseMacFeed(dmgOnly)).toEqual({ version: '1.21.0', sha512: { arm64: ARM, x64: INTEL } });
    // With update zips listed first (a signed build, and every build from 1.21.1): still the disk images' checksums.
    const yml = `version: 1.15.0\nfiles:\n  - url: Trace-1.15.0-macOS-arm64.zip\n    sha512: ${INTEL}\n    size: 1\n  - url: Trace-1.15.0-macOS-arm64.dmg\n    sha512: ${ARM}\n  - url: Trace-1.15.0-macOS-x64.zip\n    sha512: ${ARM}\n  - url: Trace-1.15.0-macOS-x64.dmg\n    sha512: ${INTEL}\npath: Trace-1.15.0-macOS-arm64.zip\nsha512: ${INTEL}\n`;
    expect(parseMacFeed(yml)).toEqual({ version: '1.15.0', sha512: { arm64: ARM, x64: INTEL } });
    const feed = async () => new Response(yml);
    expect((await latestMacRelease(feed as typeof fetch))?.version).toBe('1.15.0');
    expect(await latestMacRelease((async () => new Response('', { status: 404 })) as typeof fetch)).toBeNull();
    // An older release's disk image in the list is not taken for this version's.
    expect(parseMacFeed('version: 1.16.0\nfiles:\n  - url: Trace-1.15.0-macOS-x64.dmg\n    sha512: ' + INTEL + '\n')).toEqual({ version: '1.16.0', sha512: {} });
  });
});

describe('which version a Mac is updated to', () => {
  it('only a newer one: a Mac ahead of the downloads page is never taken back', () => {
    expect(isNewerVersion('1.21.0', '1.20.0')).toBe(true); expect(isNewerVersion('1.20.10', '1.20.9')).toBe(true); expect(isNewerVersion('2.0.0', '1.99.99')).toBe(true);
    expect(isNewerVersion('1.20.0', '1.20.0')).toBe(false); expect(isNewerVersion('1.20.0', '1.21.0')).toBe(false); expect(isNewerVersion('1.9.0', '1.10.0')).toBe(false);
  });
});

describe('a copy from the disk image that fails part way', () => {
  // Runs the script itself in bash: the download and checksum pass, the disk image mounts, and ditto copies only
  // Info.plist (naming the right version) before it fails. The Mac tools are shell functions put at the top of the
  // script, which bash prefers to any program whatever PATH holds (Git Bash's own wrapper puts its curl first).
  it.skipIf(!bash)('never reaches the point where Trace is quit and replaced, and detaches the disk image', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-mac-run-')); const mount = path.join(root, 'volume'); const marks = path.join(root, 'marks');
    fs.mkdirSync(path.join(mount, 'Trace.app', 'Contents', 'MacOS'), { recursive: true }); fs.mkdirSync(marks);
    const posix = (file: string) => file.replace(/\\/g, '/'); const log = path.join(root, 'trace-update.log'); const script = path.join(root, 'update.sh');
    const tools = [
      'uname() { echo arm64; }',
      'curl() { while [ $# -gt 0 ]; do [ "$1" = -o ] && echo image > "$2"; shift; done; return 0; }',
      'openssl() { echo digest; }',
      `base64() { cat >/dev/null; echo '${ARM}'; }`,
      `hdiutil() { if [ "$1" = attach ]; then printf '/dev/disk9\\tApple_HFS\\t%s\\n' '${posix(mount)}'; else touch '${posix(marks)}/detached'; fi; }`,
      'ditto() { mkdir -p "$2/Contents"; echo plist > "$2/Contents/Info.plist"; return 1; }',
      'defaults() { echo 1.21.1; }',
      ...['osascript', 'pkill', 'open', 'xattr'].map((name) => `${name}() { touch '${posix(marks)}/${name}'; }`),
    ].join('\n');
    // The stand-in's mount point is the test folder, not /Volumes/. The script's own log is beside the script (never in
    // /tmp, which every account shares), so a failure shows where the script stopped.
    const text = macUpdateScript('1.21.1', 47821, { arm64: ARM, x64: INTEL })
      .replace("'/\\/Volumes\\//{print $NF}'", "'{print $NF}'")
      .replace('set -u\n', `set -u\n${tools}\n`);
    fs.writeFileSync(script, text);
    try {
      let failed = false;
      try { execFileSync(bash!, [script], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch { failed = true; }
      const said = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '(no log)';
      // It stopped at the copy, with the reason: not earlier (which would not test the copy) and not later.
      expect(said).toContain('could not copy Trace.app from the disk image; Trace left as it was');
      expect(failed).toBe(true);
      expect(fs.existsSync(path.join(marks, 'detached')), said).toBe(true);
      // Trace was never asked to quit, so nothing was moved or replaced.
      for (const name of ['osascript', 'pkill', 'open', 'xattr']) expect(fs.existsSync(path.join(marks, name)), said).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
describe('a Mac update with the background runner keeping channels', () => {
  // Trace's own process (101), the runner (202) and a kept agent's MCP server (303) are all named Trace: the script waits
  // for 101 alone and never stops the other two. Run in bash with the Mac tools as shell functions, as above.
  function run(answers: boolean) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-mac-kept-')); const marks = path.join(root, 'marks'); const mount = path.join(root, 'volume');
    const posix = (file: string) => { const unix = file.replace(/\\/g, '/'); return process.platform === 'win32' ? unix.replace(/^([A-Za-z]):/, (_all, drive: string) => `/${drive.toLowerCase()}`) : unix; };
    const app = path.join(root, 'Applications', 'Trace.app'); fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true }); fs.writeFileSync(path.join(app, 'Contents', 'old'), 'old');
    fs.mkdirSync(path.join(mount, 'Trace.app'), { recursive: true }); fs.mkdirSync(marks); const log = path.join(root, 'trace-update.log'); const m = posix(marks);
    const tools = [
      'uname() { echo arm64; }', 'sleep() { :; }', 'openssl() { echo digest; }', `base64() { cat >/dev/null; echo '${ARM}'; }`,
      `curl() { case " $* " in *" -w "*) echo ${answers ? 200 : '000'};; *) while [ $# -gt 0 ]; do [ "$1" = -o ] && echo image > "$2"; shift; done;; esac; return 0; }`,
      `hdiutil() { [ "$1" = attach ] && printf '/dev/disk9\\tApple_HFS\\t%s\\n' '${posix(mount)}'; return 0; }`,
      `ditto() { mkdir -p "$2/Contents/MacOS"; printf '#!/bin/sh\\n' > "$2/Contents/MacOS/Trace"; chmod +x "$2/Contents/MacOS/Trace"; echo new > "$2/Contents/new"; }`,
      'defaults() { echo 1.21.1; }', 'xattr() { :; }', `open() { echo "$*" >> '${m}/opened'; }`,
      // Quit asks Trace (101) to quit; once it has, a new Trace started by open is 404.
      `osascript() { touch '${m}/quit'; }`,
      `pgrep() { [ -f '${m}/quit' ] && echo 404 || echo 101; echo 202; echo 303; }`,
      `ps() { case "$4" in 202) echo '/Applications/Trace.app/Contents/MacOS/Trace /Users/me/.coding-hub/runner/kits/kit-1/app/dist-electron/electron/services/runner/runner-main.js';; 303) echo '/Applications/Trace.app/Contents/MacOS/Trace /Applications/Trace.app/Contents/Resources/app/dist-electron/electron/services/hub/memory-server.js --storage /x';; *) echo '/Applications/Trace.app/Contents/MacOS/Trace';; esac; }`,
      `kill() { if [ "$1" = -0 ]; then [ "$2" = 101 ] && [ ! -f '${m}/quit' ]; else echo "$1" >> '${m}/killed'; fi; }`,
    ].join('\n');
    const text = macUpdateScript('1.21.1', 47821, { arm64: ARM, x64: INTEL }, posix(app), 101)
      .replace("'/\\/Volumes\\//{print $NF}'", "'{print $NF}'").replace('set -u\n', `set -u\n${tools}\n`);
    const script = path.join(root, 'update.sh'); fs.writeFileSync(script, text);
    try { execFileSync(bash!, [script], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch { /* Read from the log. */ }
    const read = (name: string) => fs.existsSync(path.join(marks, name)) ? fs.readFileSync(path.join(marks, name), 'utf8').split('\n').filter(Boolean) : [];
    const result = { said: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '(no log)', killed: read('killed'), opened: read('opened'), now: fs.readdirSync(path.join(app, 'Contents')).sort() };
    fs.rmSync(root, { recursive: true, force: true }); return result;
  }
  it.skipIf(!bash)('waits for Trace\'s own process only, swaps the app, and leaves the runner and MCP servers running', () => {
    const { said, killed, opened, now } = run(true);
    expect(said, said).toContain('updated to 1.21.1'); expect(said).not.toContain('did not quit');
    expect(killed).toEqual([]); expect(opened).toHaveLength(1); expect(now).toContain('new');
  });
  it.skipIf(!bash)('puts the old app back when the new one does not answer, stopping only the new Trace, not the runner or its servers', () => {
    const { said, killed, opened, now } = run(false);
    expect(said, said).toContain('restoring the previous version'); expect(killed).toEqual(['404']); expect(opened).toHaveLength(2); expect(now).toContain('old');
  });
  it('waits by process id, never for every process named Trace', () => {
    const script = macUpdateScript('1.21.1', 47821, { arm64: ARM }, '/Applications/Trace.app', 4242);
    expect(script).toContain('PID=4242;'); expect(script).not.toContain('pgrep -xq Trace'); expect(script).not.toContain('pkill');
    expect(() => macUpdateScript('1.21.1', 47821, {}, '/Applications/Trace.app', 1.5)).toThrow();
  });
});
describe('starting the update script', () => {
  const platform = process.platform;
  afterEach(() => { Object.defineProperty(process, 'platform', { value: platform }); vi.mocked(spawn).mockReset(); });
  it('returns the script’s process, so Trace knows when a script that gave up has ended', () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-mac-update-'));
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      const child = { unref: vi.fn() } as unknown as ChildProcess; vi.mocked(spawn).mockReturnValue(child);
      expect(startMacUpdate(storage, '1.15.0', 47821, { arm64: ARM, x64: INTEL }, '/Applications/Trace.app/Contents/MacOS/Trace', 4242)).toBe(child); expect(fs.readFileSync(path.join(storage, 'trace-update.sh'), 'utf8')).toContain('PID=4242;');
      expect(child.unref).toHaveBeenCalled(); expect(vi.mocked(spawn)).toHaveBeenCalledWith('/bin/bash', [path.join(storage, 'trace-update.sh')], { detached: true, stdio: 'ignore' });
    } finally { fs.rmSync(storage, { recursive: true, force: true }); }
  });
});
