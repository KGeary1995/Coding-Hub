import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { ensureKit, ensureServers, kitFiles, removeOldKits, runnerOutlivesUpdate, runnerPlace, runnerSecret, RUNNER_EXECUTABLE, serverFiles, translocated } from './kit';
import { canSymlink } from '../hub/symlink.fixture';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function temp() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-kit-')); roots.push(root); return root; }
function write(file: string, text = 'x') { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }

/** A stand-in app folder and Electron folder with the files a kit takes, and some it must not. */
function fakeApp(platform: NodeJS.Platform) {
  const root = temp(); const app = path.join(root, 'app'); const electron = path.join(root, 'electron');
  for (const name of ['runner-main.js', 'runner.js', 'protocol.js', 'tail.js', 'journal.js', 'jobs.js', 'routines.js', 'notice.js', 'client.js']) write(path.join(app, 'dist-electron', 'electron', 'services', 'runner', name));
  for (const name of ['routine-clock.js', 'cron.js', 'quiet-hours.js', 'awake-time.js', 'bots.js']) write(path.join(app, 'dist-electron', 'shared', name));
  write(path.join(app, 'dist-electron', 'electron', 'services', 'cli', 'native-pty.js')); write(path.join(app, 'dist-electron', 'electron', 'services', 'chat', 'chat-process.js')); write(path.join(app, 'dist-electron', 'electron', 'main.js'));
  const pty = path.join(app, 'node_modules', 'node-pty');
  write(path.join(pty, 'package.json'), '{}'); write(path.join(pty, 'lib', 'index.js')); write(path.join(pty, 'lib', 'worker', 'conoutSocketWorker.js'));
  write(path.join(pty, 'prebuilds', `${platform}-x64`, 'pty.node')); write(path.join(pty, 'prebuilds', `${platform}-x64`, 'pty.pdb')); write(path.join(pty, 'prebuilds', 'darwin-arm64', 'pty.node')); write(path.join(pty, 'src', 'unix', 'pty.cc'));
  const exec = path.join(electron, platform === 'win32' ? 'Trace.exe' : 'Trace');
  write(exec); for (const name of ['ffmpeg.dll', 'icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'resources.pak']) write(path.join(electron, name));
  return { app, exec, storage: path.join(root, 'storage') };
}

/** A stand-in app folder with the two MCP servers, what they load (files and packages), and files they do not. */
function fakeServers() {
  const app = path.join(temp(), 'app'); const built = path.join(app, 'dist-electron'); const hub = path.join(built, 'electron', 'services', 'hub');
  write(path.join(hub, 'memory-server.js'), 'const fs = require("node:fs"); require("path"); const { z } = require("zod"); const memory = require("./memory"); const adapter = require(\'../cli/engine-adapter\'); const data = require("./data.json"); process.stdout.write(["memory", z, memory, adapter, data.name, require("@scope/toml/parse")].join(" "));');
  write(path.join(hub, 'memory.js'), 'module.exports = require("../../../shared/items") + require("zod").z;');
  write(path.join(hub, 'data.json'), '{"name":"data"}');
  write(path.join(hub, 'channel-server.js'), 'process.stdout.write("channels " + require("./channel-address"));');
  write(path.join(hub, 'channel-address.js'), 'module.exports = "address";');
  write(path.join(hub, 'service.js'), 'require("./not-a-server");');
  write(path.join(built, 'electron', 'services', 'cli', 'engine-adapter.js'), 'module.exports = "adapter";');
  write(path.join(built, 'shared', 'items.js'), 'module.exports = "items";'); write(path.join(built, 'shared', 'other.js'));
  const modules = path.join(app, 'node_modules');
  write(path.join(modules, 'zod', 'package.json'), '{"main":"index.js","dependencies":{"zod-core":"1","inside":"1"}}'); write(path.join(modules, 'zod', 'index.js'), 'exports.z = require("zod-core") + require("inside");');
  // A dependency kept inside the package that needs it is copied with that package.
  write(path.join(modules, 'zod', 'node_modules', 'inside', 'index.js'), 'module.exports = "inside";');
  write(path.join(modules, 'zod-core', 'package.json'), '{"main":"index.js"}'); write(path.join(modules, 'zod-core', 'index.js'), 'module.exports = "core";');
  write(path.join(modules, '@scope', 'toml', 'package.json'), '{}'); write(path.join(modules, '@scope', 'toml', 'parse.js'), 'module.exports = "toml";');
  write(path.join(modules, 'react', 'package.json'), '{}'); write(path.join(modules, 'react', 'index.js'));
  return app;
}

describe('the MCP servers a launch names', () => {
  it('are the two scripts with every file and package they load, and nothing else of the app', () => {
    const app = fakeServers();
    expect(serverFiles(app).map((file) => file.to.split(path.sep).join('/'))).toEqual([
      'app/dist-electron/electron/services/cli/engine-adapter.js',
      ...['channel-address.js', 'channel-server.js', 'data.json', 'memory-server.js', 'memory.js'].map((name) => `app/dist-electron/electron/services/hub/${name}`),
      'app/dist-electron/shared/items.js',
      'app/node_modules/@scope/toml/package.json', 'app/node_modules/@scope/toml/parse.js',
      'app/node_modules/zod-core/index.js', 'app/node_modules/zod-core/package.json',
      'app/node_modules/zod/index.js', 'app/node_modules/zod/node_modules/inside/index.js', 'app/node_modules/zod/package.json',
    ].sort());
  });

  it('are copied into the kit, where they still start once an update has removed the app folder', () => {
    const app = fakeServers(); const kit = path.join(temp(), 'runner', 'kits', 'kit-1'); fs.mkdirSync(kit, { recursive: true });
    const servers = ensureServers(kit, app);
    for (const script of [servers.memory, servers.channels]) { expect(path.relative(kit, script).startsWith('..')).toBe(false); expect(path.relative(app, script).startsWith('..')).toBe(true); }
    expect(ensureServers(kit, app)).toEqual(servers);
    // Windows' installer removes the install folder before it writes the new one: the copies need nothing from it.
    fs.renameSync(app, `${app}-updating`);
    const run = (script: string) => execFileSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: '' } });
    expect(run(servers.memory)).toBe('memory coreinside itemscoreinside adapter data toml'); expect(run(servers.channels)).toBe('channels address');
    // The next version's scripts get a copy of their own beside it: a CLI started before still names the first.
    fs.renameSync(`${app}-updating`, app); write(path.join(app, 'dist-electron', 'shared', 'items.js'), 'module.exports = "changed";');
    const next = ensureServers(kit, app); expect(next.memory).not.toBe(servers.memory);
    expect(run(next.memory)).toContain('changedcoreinside'); expect(run(servers.memory)).toContain('itemscoreinside');
    expect(fs.readdirSync(path.join(kit, 'servers')).length).toBe(2);
  });

  it('are refused when a file or a package a script loads is missing, so a launch names the app\'s own', () => {
    const app = fakeServers(); const kit = path.join(temp(), 'kit');
    fs.rmSync(path.join(app, 'dist-electron', 'shared', 'items.js'));
    expect(() => ensureServers(kit, app)).toThrow(/shared\/items.*is missing/); expect(fs.existsSync(path.join(kit, 'servers'))).toBe(false);
    write(path.join(app, 'dist-electron', 'shared', 'items.js')); fs.rmSync(path.join(app, 'node_modules', 'zod'), { recursive: true });
    expect(() => ensureServers(kit, app)).toThrow(/package zod.*is missing/);
    fs.rmSync(path.join(app, 'dist-electron', 'electron', 'services', 'hub', 'channel-server.js'));
    expect(() => serverFiles(app)).toThrow();
  });
});

describe('whether kept channels outlive an update', () => {
  it('on Windows and on a Mac, but not from App Translocation, and not elsewhere', () => {
    const app = '/Applications/Trace.app/Contents/MacOS/Trace'; const moved = '/private/var/folders/x1/abc/T/AppTranslocation/0F3A-11/d/Trace.app/Contents/MacOS/Trace';
    expect(runnerOutlivesUpdate('win32', [moved])).toBe(true);
    expect(runnerOutlivesUpdate('darwin', [app, null])).toBe(true); expect(runnerOutlivesUpdate('darwin', [app, `${app} /Users/me/.coding-hub/runner/kits/kit-1/app/dist-electron/electron/services/runner/runner-main.js`])).toBe(true);
    // Trace's own program, or the runner's (as it said, or its command line from ps), inside App Translocation.
    expect(runnerOutlivesUpdate('darwin', [moved, null])).toBe(false); expect(runnerOutlivesUpdate('darwin', [app, `${moved} /Users/me/kit/runner-main.js`])).toBe(false);
    expect(runnerOutlivesUpdate('linux', [app])).toBe(false);
    expect(translocated('/Users/me/Downloads/AppTranslocation.app/Contents/MacOS/Trace')).toBe(false);
  });
});

describe('runner kit', () => {
  it('takes only the runner, node-pty for this computer, and Electron as Node', () => {
    const { app, exec } = fakeApp('win32');
    const taken = kitFiles(app, exec, 'win32', 'x64').map((file) => file.to.split(path.sep).join('/')).sort();
    expect(taken).toEqual([
      'Trace Runner.exe', 'app/dist-electron/electron/services/chat/chat-process.js', 'app/dist-electron/electron/services/cli/native-pty.js',
      ...['jobs.js', 'journal.js', 'notice.js', 'protocol.js', 'routines.js', 'runner-main.js', 'runner.js', 'tail.js'].map((name) => `app/dist-electron/electron/services/runner/${name}`),
      'app/dist-electron/shared/awake-time.js', 'app/dist-electron/shared/cron.js', 'app/dist-electron/shared/quiet-hours.js', 'app/dist-electron/shared/routine-clock.js',
      'app/node_modules/node-pty/lib/index.js', 'app/node_modules/node-pty/lib/worker/conoutSocketWorker.js', 'app/node_modules/node-pty/package.json', 'app/node_modules/node-pty/prebuilds/win32-x64/pty.node',
      'ffmpeg.dll', 'icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
    ].sort());
  });

  it('is copied once, outside the app folder, and copied again only when its files change', () => {
    const { app, exec, storage } = fakeApp('win32'); const place = runnerPlace(storage, 'win32');
    const kit = ensureKit(place, app, exec, 'win32');
    expect(kit.program).toBe(path.join(kit.folder, RUNNER_EXECUTABLE)); expect(fs.existsSync(kit.script)).toBe(true);
    expect(path.relative(app, kit.folder).startsWith('..')).toBe(true);
    expect(ensureKit(place, app, exec, 'win32').folder).toBe(kit.folder);
    write(path.join(app, 'dist-electron', 'electron', 'services', 'runner', 'runner.js'), 'changed');
    const next = ensureKit(place, app, exec, 'win32'); expect(next.folder).not.toBe(kit.folder);
    removeOldKits(place, [next.folder]); expect(fs.readdirSync(place.kits)).toEqual([path.basename(next.folder)]);
  });

  it('runs Electron from its own place outside Windows', () => {
    const { app, exec, storage } = fakeApp('linux'); const kit = ensureKit(runnerPlace(storage, 'linux'), app, exec, 'linux');
    expect(kit.program).toBe(exec); expect(fs.existsSync(path.join(kit.folder, RUNNER_EXECUTABLE))).toBe(false);
  });

  it('refuses a kit with a file missing', () => {
    const { app, exec, storage } = fakeApp('win32'); fs.rmSync(path.join(app, 'dist-electron', 'electron', 'services', 'runner', 'tail.js'));
    expect(() => ensureKit(runnerPlace(storage, 'win32'), app, exec, 'win32')).toThrow(/tail\.js is missing/);
  });

  it('has an address for each storage folder, and one secret kept for this user', () => {
    const first = runnerPlace('C:\\Users\\a\\.coding-hub', 'win32'); const again = runnerPlace('c:\\users\\A\\.coding-hub', 'win32'); const other = runnerPlace('C:\\temp\\test-storage', 'win32');
    expect(first.address).toMatch(/^\\\\\.\\pipe\\trace-runner-v1\.2-[0-9a-f]{16}$/); expect(again.address).toBe(first.address); expect(other.address).not.toBe(first.address);
    expect(runnerPlace('/home/a/.coding-hub', 'linux').address).toBe(path.join('/home/a/.coding-hub', 'runner', 'v1.2.sock'));
    // The first generation's address is the one every Trace up to 1.98.0 used, so its runner is still found.
    expect(runnerPlace('/home/a/.coding-hub', 'linux', 1).address).toBe(path.join('/home/a/.coding-hub', 'runner', 'v1.sock')); expect(runnerPlace('C:\\Users\\a\\.coding-hub', 'win32', 1).address).toMatch(/trace-runner-v1-[0-9a-f]{16}$/);
    const place = runnerPlace(temp()); const secret = runnerSecret(place); expect(secret.length).toBeGreaterThanOrEqual(32); expect(runnerSecret(place)).toBe(secret);
  });
  it.skipIf(!canSymlink)('keeps the kit its runner runs from when the storage folder is reached through a link (a Mac\'s /var)', () => {
    const real = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-kit-real-')); const link = `${real}-link`; fs.symlinkSync(real, link, 'dir');
    try {
      const place = runnerPlace(link); fs.mkdirSync(path.join(place.kits, 'kit-used'), { recursive: true }); fs.mkdirSync(path.join(place.kits, 'kit-old'));
      // The runner says where it runs from as its own path resolves: through the real folder.
      removeOldKits(place, [path.join(fs.realpathSync(place.kits), 'kit-used')]);
      expect(fs.readdirSync(place.kits)).toEqual(['kit-used']);
    } finally { fs.rmSync(link, { force: true }); fs.rmSync(real, { recursive: true, force: true }); }
  });
});

