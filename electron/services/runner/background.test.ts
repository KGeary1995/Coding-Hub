import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { BackgroundRunner, commandLine } from './background';
import { RunnerClient } from './client';
import { RUNNER_EXECUTABLE, runnerPlace, runnerSecret } from './kit';
import { encode, FrameReader, Kind, RUNNER_PROTOCOL } from './protocol';
import { Runner, type RunnerPty } from './runner';

const cleanup: string[] = []; const servers: net.Server[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve)); for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const listen = (server: net.Server, address: string) => { servers.push(server); return new Promise<void>((resolve) => server.listen(address, resolve)); };
const stillPty = (): RunnerPty => ({ pid: 4321, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} });

describe('the program Trace\'s MCP servers run with', () => {
  it('is the answering runner\'s kit on Windows, never the install folder an update stops; nothing elsewhere or without a kit', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'server-program-')); cleanup.push(root);
    // No app files to make a kit from: no program, so Trace's own is used.
    const runner = new BackgroundRunner(root, path.join(root, 'no-app'), path.join(root, 'Trace.exe'));
    expect(runner.serverProgram('win32')).toBeNull(); expect(runner.serverProgram('darwin')).toBeNull();
    // The runner that answered names its kit: its copy of Electron is used, and only on Windows.
    const home = path.join(root, 'runner', 'kits', 'kit-1'); fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, RUNNER_EXECUTABLE), '');
    (runner as unknown as { home: string }).home = home;
    expect(runner.serverProgram('win32')).toBe(path.join(home, RUNNER_EXECUTABLE)); expect(runner.serverProgram('linux')).toBeNull();
  });
});

describe('the scripts Trace\'s MCP servers run', () => {
  const write = (file: string, text = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  it('are this Trace\'s copies in the kit of that program on Windows, never the install folder an update replaces', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'server-scripts-')); cleanup.push(root);
    const app = path.join(root, 'Programs', 'Trace', 'resources', 'app'); const hub = path.join(app, 'dist-electron', 'electron', 'services', 'hub');
    write(path.join(hub, 'memory-server.js'), 'require("./memory");'); write(path.join(hub, 'memory.js')); write(path.join(hub, 'channel-server.js'));
    const runner = new BackgroundRunner(path.join(root, 'storage'), app, path.join(root, 'Programs', 'Trace', 'Trace.exe'));
    // No kit to be had (no runner answered, and this stand-in app has no runner files to make one from): the app's own.
    expect(runner.serverScripts('win32')).toBeNull();
    // A kit they cannot be copied into (a script is missing in the app folder) is not tried again at every launch.
    const broken = new BackgroundRunner(path.join(root, 'storage'), path.join(root, 'no-app'), path.join(root, 'Trace.exe')); const other = path.join(root, 'storage', 'runner', 'kits', 'kit-0'); write(path.join(other, RUNNER_EXECUTABLE));
    (broken as unknown as { home: string }).home = other; expect(broken.serverScripts('win32')).toBeNull(); expect((broken as unknown as { served: Map<string, unknown> }).served.get(other)).toBeNull();
    // The runner an earlier Trace started answers from its kit, which has no such scripts: this Trace's are copied into it.
    const home = path.join(root, 'storage', 'runner', 'kits', 'kit-1'); write(path.join(home, RUNNER_EXECUTABLE));
    (runner as unknown as { home: string }).home = home;
    const servers = runner.serverScripts('win32')!;
    for (const script of [servers.memory, servers.channels]) { expect(fs.existsSync(script)).toBe(true); expect(path.relative(home, script).startsWith('..')).toBe(false); expect(path.relative(path.join(root, 'Programs'), script).startsWith('..')).toBe(true); }
    expect(path.basename(servers.memory)).toBe('memory-server.js'); expect(fs.existsSync(path.join(path.dirname(servers.memory), 'memory.js'))).toBe(true);
    // The install folder gone (an update under way): launches go on naming the copies.
    fs.rmSync(path.join(root, 'Programs'), { recursive: true }); expect(runner.serverScripts('win32')).toEqual(servers);
    // Elsewhere the program is Trace's own, and so are the scripts.
    expect(runner.serverScripts('darwin')).toBeNull(); expect(runner.serverScripts('linux')).toBeNull();
  });
});

describe('the program the runner runs as', () => {
  it('is what its welcome says (for keptThroughUpdate in main.ts), and unknown from an earlier runner that does not say', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-program-')); cleanup.push(root);
    const place = runnerPlace(root); const secret = runnerSecret(place);
    const real = new Runner(secret, { spawn: stillPty, exit: () => {}, program: '/Applications/Trace.app/Contents/MacOS/Trace' }); await listen(net.createServer((socket) => real.connect(socket)), place.address);
    const runner = new BackgroundRunner(root, root, root); expect(runner.program).toBeNull();
    await runner.keptRuns(); expect(runner.program).toBe('/Applications/Trace.app/Contents/MacOS/Trace'); runner.close();
    await new Promise((resolve) => servers.pop()!.close(resolve));
    const earlier = new Runner(secret, { spawn: stillPty, exit: () => {} }); await listen(net.createServer((socket) => earlier.connect(socket)), place.address);
    const again = new BackgroundRunner(root, root, root); await again.keptRuns(); if (process.platform !== 'darwin') expect(again.program).toBeNull(); again.close();
  });
  it.skipIf(process.platform === 'win32')('reads the command line of a process from ps (an earlier runner on a Mac), and nothing for no process', async () => {
    expect(await commandLine(process.pid)).toContain(path.basename(process.execPath)); expect(await commandLine(0)).toBeNull();
  });
});

describe('the runs the runner kept', () => {
  it('are none with no runner, unknown (a rejection, not cached) when one is there but does not answer, and listed once it does', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-runs-')); cleanup.push(root);
    const place = runnerPlace(root); const secret = runnerSecret(place);
    // Nothing listens: no runner, so it kept nothing (auto-memory may then remove every run's file).
    await expect(new BackgroundRunner(root, root, root).keptRuns()).resolves.toEqual([]);
    // Something is there but turns Trace away (a runner closing after an update): what it holds is unknown.
    const runner = new BackgroundRunner(root, root, root);
    const draining = net.createServer((socket) => { const reader = new FrameReader(); socket.on('error', () => {}); socket.on('data', (chunk) => { if (reader.push(chunk).length) socket.write(encode(Kind.welcome, 0, { version: RUNNER_PROTOCOL, pid: 1, draining: true })); }); });
    await listen(draining, place.address);
    await expect(runner.keptRuns()).rejects.toThrow(); await expect(runner.keptRuns()).rejects.toThrow();
    await new Promise((resolve) => draining.close(resolve)); servers.length = 0;
    // A runner that answers, holding a channel's terminal from before: its run is kept, asked again by the same Trace.
    const sockets: net.Socket[] = [];
    const real = new Runner(secret, { spawn: stillPty, exit: () => {} }); const server = net.createServer((socket) => { sockets.push(socket); real.connect(socket); }); await listen(server, place.address);
    const before = new RunnerClient(place.address, secret); await before.connect();
    await before.spawn({ id: 'run-1', file: 'claude', args: [], cwd: root, env: {}, cols: 80, rows: 24, meta: { session: { sessionId: 'tile-1', runId: 'run-1' } } }); before.close();
    await expect(runner.keptRuns()).resolves.toEqual(['run-1']); expect(await runner.kept()).toEqual(['tile-1']);
    // The runner goes away: its terminals went with it, so none is left to take up.
    let lost = false; runner.onProblem = () => { lost = true; }; for (const socket of sockets) socket.destroy();
    for (const end = Date.now() + 3000; !lost && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await runner.kept()).toEqual([]); expect(await runner.take('tile-1')).toBeNull();
    runner.close();
  });
});

describe('a runner an earlier Trace left running', () => {
  it('is asked for the channels it kept, while a new channel starts in this Trace\'s own, and both kits stay', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-')); cleanup.push(root);
    const before = runnerPlace(root, process.platform, 1); const now = runnerPlace(root); const secret = runnerSecret(now); expect(before.address).not.toBe(now.address);
    const kit = (name: string) => { const folder = path.join(now.kits, name); fs.mkdirSync(folder, { recursive: true }); return folder; };
    const spawned: string[] = []; const pty = (where: string): RunnerPty => { spawned.push(where); return stillPty(); };
    const old = new Runner(secret, { spawn: () => pty('old'), exit: () => {}, home: kit('kit-old'), program: '/old' }); await listen(net.createServer((socket) => old.connect(socket)), before.address);
    // Kept by the earlier Trace, which quit.
    const earlier = new RunnerClient(before.address, secret); await earlier.connect(); await earlier.setRoutines([{ id: 'r', botId: 'b', cron: '* * * * *', timezone: 'UTC', checkedAt: new Date().toISOString(), runsLeft: 1, minutesPerRun: 1, spawn: { id: 'r', file: 'x', args: [], cwd: root, env: {}, cols: 80, rows: 24 } }]);
    await earlier.spawn({ id: 'run-1', file: 'claude', args: [], cwd: root, env: {}, cols: 80, rows: 24, meta: { session: { sessionId: 'tile-1', runId: 'run-1', engine: 'claude' } } }); earlier.close();
    // Only the earlier runner is there: what it kept is found, and none of the new kind is started just to ask.
    const trace = new BackgroundRunner(root, root, root);
    expect(await trace.kept()).toEqual(['tile-1']); expect(await trace.keptRuns()).toEqual(['run-1']); expect(await trace.keptEngines()).toEqual(['claude']);
    const fresh = new Runner(secret, { spawn: () => pty('new'), exit: () => {}, home: kit('kit-new'), program: '/new' }); await listen(net.createServer((socket) => fresh.connect(socket)), now.address); const unused = kit('kit-unused');
    const meta = (id: string) => ({ session: { sessionId: id, runId: `run-${id}`, engine: 'claude', pid: 0, cwd: root } }) as never;
    // What still names an old kit hears of it while that kit is there (Gemini's plugin).
    const told: [string, boolean][] = []; trace.onKits = (kits) => told.push([kits, fs.existsSync(unused)]);
    await trace.spawn('claude', [], { cwd: root }, meta('tile-2')); expect(told).toEqual([[now.kits, true]]); expect(spawned).toEqual(['old', 'new']); expect(fresh.list()).toHaveLength(1);
    expect(fs.existsSync(path.join(now.kits, 'kit-old'))).toBe(true); expect(fs.existsSync(path.join(now.kits, 'kit-new'))).toBe(true); expect(fs.existsSync(unused)).toBe(false);
    expect(trace.programs).toEqual(['/new', '/old']);
    // Its channel is taken up from it, can be given back, and another's is not there.
    expect((await trace.take('tile-1'))?.meta.session.runId).toBe('run-1'); trace.giveBack('tile-1'); expect((await trace.take('tile-1'))?.meta.session.runId).toBe('run-1'); expect(await trace.take('tile-3')).toBeNull();
    // Routines are the new runner's alone, or each would run twice.
    expect(await trace.setRoutines([], false)).toBe(true); await trace.firedRoutines(); expect(old.routines.armed()).toBe(false);
    trace.close();
  });
});
