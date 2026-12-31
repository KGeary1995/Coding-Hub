import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { RUNNER_GENERATION, RUNNER_PROTOCOL } from './protocol';

/**
 * The background runner's own copy of what it needs (docs/background-runner.md, section 3). Trace's Windows installer
 * stops every process running from the install folder and cannot replace a file one holds, so the runner never runs
 * from there: Electron's executable and the four files it needs as Node, the runner's scripts and node-pty are copied
 * into Trace's storage folder, into a folder named by their contents, once for each version of them.
 */
const RUNNER_SCRIPTS = ['runner-main.js', 'runner.js', 'protocol.js', 'tail.js', 'journal.js', 'jobs.js', 'routines.js', 'notice.js'];
/** Shared pure modules the runner's scripts import (bot routines' clock, quiet hours and time awake, docs/bots.md section 4.4). */
const SHARED_SCRIPTS = ['routine-clock.js', 'cron.js', 'quiet-hours.js', 'awake-time.js'];
/** Electron as Node needs only these beside its executable (checked 2026-11-24 with node-pty under Electron 39). */
const WINDOWS_RUNTIME = ['ffmpeg.dll', 'icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin'];
export const RUNNER_EXECUTABLE = 'Trace Runner.exe';

export interface RunnerPlace { address: string; secretFile: string; kits: string }

/** Where this Trace's runner listens, and its secret. The address depends on the storage folder, so a test's or a
 * second install's runner never answers another's Trace; and on its generation (the first has none in its name). */
export function runnerPlace(storageRoot: string, platform: NodeJS.Platform = process.platform, generation = RUNNER_GENERATION): RunnerPlace {
  const folder = path.join(storageRoot, 'runner'); const version = `v${RUNNER_PROTOCOL}${generation > 1 ? `.${generation}` : ''}`;
  const address = platform === 'win32' ? `\\\\.\\pipe\\trace-runner-${version}-${createHash('sha256').update(path.resolve(storageRoot).toLowerCase()).digest('hex').slice(0, 16)}` : path.join(folder, `${version}.sock`);
  return { address, secretFile: path.join(folder, 'secret'), kits: path.join(folder, 'kits') };
}

/** The secret a Trace says hello with, made once and readable only by this user. */
export function runnerSecret(place: RunnerPlace): string {
  try { const saved = fs.readFileSync(place.secretFile, 'utf8').trim(); if (saved.length >= 32) return saved; } catch { /* Made below. */ }
  fs.mkdirSync(path.dirname(place.secretFile), { recursive: true, mode: 0o700 });
  const made = randomBytes(32).toString('base64url'); fs.writeFileSync(place.secretFile, made, { mode: 0o600 }); return made;
}

interface KitFile { from: string; to: string }

/** What a kit holds, from the app's folder (`app.getAppPath()`; Trace ships unpacked, asar is off) and Electron's. */
export function kitFiles(appPath: string, execPath: string, platform: NodeJS.Platform = process.platform, arch: string = process.arch): KitFile[] {
  const files: KitFile[] = [];
  const built = path.join(appPath, 'dist-electron', 'electron', 'services');
  for (const name of RUNNER_SCRIPTS) files.push({ from: path.join(built, 'runner', name), to: path.join('app', 'dist-electron', 'electron', 'services', 'runner', name) });
  for (const name of SHARED_SCRIPTS) files.push({ from: path.join(appPath, 'dist-electron', 'shared', name), to: path.join('app', 'dist-electron', 'shared', name) });
  files.push({ from: path.join(built, 'cli', 'native-pty.js'), to: path.join('app', 'dist-electron', 'electron', 'services', 'cli', 'native-pty.js') });
  files.push({ from: path.join(built, 'chat', 'chat-process.js'), to: path.join('app', 'dist-electron', 'electron', 'services', 'chat', 'chat-process.js') });
  // node-pty finds its binary in build/Release (a local build) or prebuilds/<platform>-<arch>.
  const pty = path.join(appPath, 'node_modules', 'node-pty');
  for (const part of ['package.json', 'lib', path.join('prebuilds', `${platform}-${arch}`), path.join('build', 'Release')]) for (const file of walk(path.join(pty, part))) files.push({ from: file, to: path.join('app', 'node_modules', 'node-pty', path.relative(pty, file)) });
  if (platform === 'win32') {
    // The job-object helper (scripts/build-jobs-helper.cjs), when it was built: a source run without C++ tools has none.
    const helper = path.join(appPath, 'dist-electron', 'native', 'trace-jobs.exe'); if (fs.existsSync(helper)) files.push({ from: helper, to: path.join('app', 'dist-electron', 'native', 'trace-jobs.exe') });
    files.push({ from: execPath, to: RUNNER_EXECUTABLE });
    for (const name of WINDOWS_RUNTIME) files.push({ from: path.join(path.dirname(execPath), name), to: name });
  }
  return files.filter((file) => !file.from.endsWith('.pdb'));
}

function walk(target: string): string[] {
  let stat: fs.Stats; try { stat = fs.statSync(target); } catch { return []; }
  if (stat.isFile()) return [target];
  return fs.readdirSync(target).flatMap((name) => walk(path.join(target, name)));
}

export interface Kit { folder: string; program: string; script: string }

/**
 * The kit for this Trace, copied when it is not there yet. Its folder is named by the size and time of each file and
 * Electron's version, so a new Trace with changed runner files gets a new kit, and an unchanged one reuses it. A kit is
 * finished by renaming it into place, so a half-copied one is never used.
 */
export function ensureKit(place: RunnerPlace, appPath: string, execPath: string, platform: NodeJS.Platform = process.platform): Kit {
  const files = kitFiles(appPath, execPath, platform);
  const missing = files.find((file) => !fs.existsSync(file.from)); if (missing) throw new Error(`The background runner's file ${missing.from} is missing.`);
  const folder = path.join(place.kits, `kit-${stamp(`${process.versions.electron ?? process.version}|${RUNNER_PROTOCOL}`, files)}`);
  const kit = { folder, program: platform === 'win32' ? path.join(folder, RUNNER_EXECUTABLE) : execPath, script: path.join(folder, 'app', 'dist-electron', 'electron', 'services', 'runner', 'runner-main.js') };
  if (fs.existsSync(kit.script)) return kit;
  copyInto(folder, files, kit.script);
  return kit;
}

/** A name for these files as they are now: the size and time of each, after `first`. */
function stamp(first: string, files: KitFile[]): string {
  const hash = createHash('sha256').update(first);
  for (const file of files) { const stat = fs.statSync(file.from); hash.update(`${file.to}|${stat.size}|${stat.mtimeMs}`); }
  return hash.digest('hex').slice(0, 16);
}
/** Copies `files` into `folder`, finished by renaming it into place; `proof` is a file of it, there when another copy got there first. */
function copyInto(folder: string, files: KitFile[], proof: string) {
  const staging = `${folder}.${process.pid}.partial`;
  fs.rmSync(staging, { recursive: true, force: true });
  for (const file of files) { const to = path.join(staging, file.to); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(file.from, to); }
  try { fs.renameSync(staging, folder); } catch (error) { fs.rmSync(staging, { recursive: true, force: true }); if (!fs.existsSync(proof)) throw error; }
}

/** Trace's MCP servers for agents: shared memory (`coding-hub-memory`) and the channel tools (`trace-channels`). */
export const SERVER_SCRIPTS = { memory: 'memory-server.js', channels: 'channel-server.js' } as const;
/** Where a kit's copy of each is. */
export type KitServers = Record<keyof typeof SERVER_SCRIPTS, string>;
const HUB = path.join('dist-electron', 'electron', 'services', 'hub');

/**
 * Everything the two servers load, from the app's folder: each script, every file it requires (followed through the
 * built scripts' `require` calls), and the packages those name, whole, with the packages they depend on. Read from the
 * scripts, not listed here, so a new import never leaves a copy that cannot start. Throws when a file is not there.
 */
export function serverFiles(appPath: string): KitFile[] {
  const found = new Set<string>(); const packages = new Set<string>();
  const isFile = (target: string) => { try { return fs.statSync(target).isFile(); } catch { return false; } };
  const follow = (script: string) => {
    if (found.has(script)) return; found.add(script); if (!script.endsWith('.js')) return;
    for (const [, , name] of fs.readFileSync(script, 'utf8').matchAll(/\brequire\(\s*(["'])([^"']+)\1\s*\)/g)) {
      // Electron's own module is part of the program, not a package in the app's folder.
      if (name.startsWith('node:') || builtinModules.includes(name) || name === 'electron') continue;
      if (!name.startsWith('.')) { packages.add(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/')); continue; }
      const base = path.resolve(path.dirname(script), name); const file = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')].find(isFile);
      if (!file) throw new Error(`${name}, which ${script} loads, is missing.`);
      follow(file);
    }
  };
  for (const name of Object.values(SERVER_SCRIPTS)) follow(path.join(appPath, HUB, name));
  // A package a script names must be there; one another package depends on may be inside that package instead.
  const taken = new Set<string>();
  const take = (name: string, named: boolean) => {
    if (taken.has(name)) return; const root = path.join(appPath, 'node_modules', name);
    let needs: Record<string, string>;
    try { needs = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {}; }
    catch { if (named) throw new Error(`The package ${name}, which Trace's MCP servers load, is missing.`); return; }
    taken.add(name); for (const file of walk(root)) found.add(file);
    for (const dependency of Object.keys(needs)) take(dependency, false);
  };
  for (const name of packages) take(name, true);
  return [...found].sort().map((from) => ({ from, to: path.join('app', path.relative(appPath, from)) }));
}

/**
 * A copy of Trace's MCP servers inside a kit (`kitFolder`: the kit of the program that runs them, BackgroundRunner
 * `serverProgram`), made when it is not there yet. A launch names these, never the scripts in the install folder: Windows'
 * installer removes that folder and writes it again while it updates, and a CLI that starts its servers just then finds
 * no script, shows both as failed and does not try again (2026-12-15: a channel started 21 s before the new files were
 * there). In `servers/<name>`, named by the size and time of each file, so it is this Trace's own version of them, also
 * in the kit of a runner an earlier Trace started. It goes with its kit, which stays while its runner or a server runs.
 */
export function ensureServers(kitFolder: string, appPath: string): KitServers {
  const files = serverFiles(appPath);
  const folder = path.join(kitFolder, 'servers', stamp('servers', files));
  const servers = { memory: path.join(folder, 'app', HUB, SERVER_SCRIPTS.memory), channels: path.join(folder, 'app', HUB, SERVER_SCRIPTS.channels) };
  if (!fs.existsSync(servers.memory)) copyInto(folder, files, servers.memory);
  return servers;
}

/**
 * Removes kits no runner uses: every one but `keep` (this Trace's, and the one the answering runner runs from). Each is
 * renamed first, which Windows refuses while a program in it runs (a runner on an older protocol, still draining), so
 * a kit in use is never half deleted: its runner loads node-pty's files again for each terminal it starts.
 */
export function removeOldKits(place: RunnerPlace, keep: string[]) {
  let names: string[]; try { names = fs.readdirSync(place.kits); } catch { return; }
  // Real paths: the runner names its kit as its own path resolves (a Mac's /var is /private/var), so a kit in use is never taken for an old one.
  const real = (folder: string) => { try { return fs.realpathSync(folder).toLowerCase(); } catch { return path.resolve(folder).toLowerCase(); } };
  const kept = new Set(keep.map(real));
  for (const name of names) {
    const folder = path.join(place.kits, name); if (kept.has(real(folder))) continue;
    const trash = name.endsWith('.trash') ? folder : `${folder}.${process.pid}.trash`;
    try { if (trash !== folder) fs.renameSync(folder, trash); fs.rmSync(trash, { recursive: true, force: true }); } catch { /* In use: removed another time. */ }
  }
}

/**
 * Whether channels the runner keeps go on running through an update of Trace (docs/background-runner.md, section 3).
 * Windows: yes, its runner runs from the kit, outside the install folder. A Mac: yes (the owner's Mac, 2026-12-08: a
 * runner ran from 30 Nov through many quits and an update that replaced Trace.app on 7 Dec; the old executable keeps
 * running after the bundle is replaced, and the rest of its kit is in Trace's storage folder), unless any of `programs`
 * (Trace's own, and the runner's as it said or as `ps` showed it) is inside App Translocation: a quarantined app macOS
 * runs from a temporary read-only copy, whose runner is not trusted to outlive the copy. Elsewhere no.
 */
export function runnerOutlivesUpdate(platform: NodeJS.Platform, programs: (string | null | undefined)[]): boolean {
  if (platform === 'win32') return true;
  return platform === 'darwin' && !programs.some((program) => program && translocated(program));
}
/** A path inside macOS's App Translocation (/private/var/folders/…/AppTranslocation/<id>/d/Trace.app). */
export const translocated = (program: string) => /\/AppTranslocation\//.test(program);

/** Starts the runner from its kit, detached: it outlives this Trace and is never in its process tree's way. */
export function startRunner(kit: Kit, place: RunnerPlace) {
  const child = spawn(kit.program, [kit.script], { cwd: kit.folder, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CODING_HUB_RUNNER_ADDRESS: place.address, CODING_HUB_RUNNER_SECRET_FILE: place.secretFile } });
  child.on('error', () => {}); child.unref();
}

/** The ports Trace's hook and channel-tool servers had, so they come back on them (agents still running call there). */
export interface SavedPorts { attention?: number | null; tools?: number | null }
export function readPorts(place: RunnerPlace): SavedPorts {
  try { const saved = JSON.parse(fs.readFileSync(path.join(path.dirname(place.secretFile), 'ports.json'), 'utf8')) as SavedPorts; return { attention: Number(saved.attention) || null, tools: Number(saved.tools) || null }; } catch { return {}; }
}
export function writePorts(place: RunnerPlace, ports: SavedPorts) {
  fs.mkdirSync(path.dirname(place.secretFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(path.dirname(place.secretFile), 'ports.json'), JSON.stringify(ports), { mode: 0o600 });
}
