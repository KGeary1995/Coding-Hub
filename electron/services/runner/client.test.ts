import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunnerRoutine } from './routines';
import { RunnerClient } from './client';
import { Runner, type RunnerPty as HeldPty } from './runner';
import { encode, FrameReader, Kind, RUNNER_PROTOCOL, type Frame } from './protocol';

class FakePty implements HeldPty {
  pid = 777; written: string[] = []; size: [number, number] | null = null; calls: string[] = [];
  private data: ((data: string) => void)[] = []; private exit: ((event: { exitCode: number }) => void)[] = []; private errors: ((data: string) => void)[] = [];
  onStderr(listener: (data: string) => void) { this.errors.push(listener); }
  complain(text: string) { for (const listener of this.errors) listener(text); }
  onData(listener: (data: string) => void) { this.data.push(listener); }
  onExit(listener: (event: { exitCode: number }) => void) { this.exit.push(listener); }
  write(data: string) { this.written.push(data); }
  resize(cols: number, rows: number) { this.size = [cols, rows]; }
  pause() { this.calls.push('pause'); } resume() { this.calls.push('resume'); }
  kill() { this.calls.push('kill'); this.end(130); }
  emit(text: string) { for (const listener of this.data) listener(text); }
  end(exitCode: number) { for (const listener of this.exit) listener({ exitCode }); }
}

const servers: net.Server[] = []; const clients: RunnerClient[] = [];
afterEach(() => { for (const client of clients.splice(0)) client.close(); for (const server of servers.splice(0)) server.close(); });
async function until(check: () => boolean, timeout = 3000) { const end = Date.now() + timeout; while (!check()) { if (Date.now() > end) throw new Error('Timed out'); await new Promise((resolve) => setTimeout(resolve, 10)); } }

async function start() {
  const ptys: FakePty[] = [];
  const runner = new Runner('secret', { spawn: () => { const pty = new FakePty(); ptys.push(pty); return pty; }, exit: () => {} });
  const address = process.platform === 'win32' ? `\\\\.\\pipe\\trace-runner-client-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `trace-runner-client-${randomBytes(6).toString('hex')}.sock`);
  const sockets: net.Socket[] = [];
  const server = net.createServer((socket) => { sockets.push(socket); runner.connect(socket); }); servers.push(server);
  await new Promise<void>((resolve) => server.listen(address, resolve));
  const client = async (secret = 'secret') => { const made = new RunnerClient(address, secret); clients.push(made); await made.connect(); return made; };
  return { ptys, client, address, dropAll: () => { for (const socket of sockets) socket.destroy(); } };
}
const request = (id: string) => ({ id, file: 'claude', args: [], cwd: '/w', env: {}, cols: 120, rows: 40, meta: { sessionId: `s-${id}` } });

describe('RunnerClient', () => {
  it('starts a terminal that behaves like node-pty for PtyManager', async () => {
    const { ptys, client } = await start(); const trace = await client();
    const pty = await trace.spawn(request('run-1'));
    expect([pty.pid, pty.cols, pty.rows]).toEqual([777, 120, 40]);
    const seen: string[] = []; pty.onData((text) => seen.push(text)); let exit: number | null = null; pty.onExit(({ exitCode }) => { exit = exitCode; });
    pty.write('hé\r'); pty.resize(90, 20); pty.pause(); pty.resume();
    await until(() => ptys[0].written.length === 1 && ptys[0].calls.length === 2);
    expect(ptys[0].written).toEqual(['hé\r']); expect(ptys[0].size).toEqual([90, 20]); expect(ptys[0].calls).toEqual(['pause', 'resume']); expect([pty.cols, pty.rows]).toEqual([90, 20]);
    ptys[0].emit('out ✓'); await until(() => seen.join('') === 'out ✓');
    ptys[0].end(4); await until(() => exit === 4);
  });

  it('refuses a spawn the runner could not start, by its id', async () => {
    const runner = new Runner('s', { spawn: () => { throw new Error('not found'); }, exit: () => {} });
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\trace-runner-client-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `trace-runner-client-${randomBytes(6).toString('hex')}.sock`);
    const server = net.createServer((socket) => runner.connect(socket)); servers.push(server); await new Promise<void>((resolve) => server.listen(address, resolve));
    const trace = new RunnerClient(address, 's'); clients.push(trace); await trace.connect();
    await expect(trace.spawn(request('run-1'))).rejects.toThrow('not found');
  });

  it('is turned away without the secret', async () => {
    const { address } = await start(); const stranger = new RunnerClient(address, 'wrong');
    await expect(stranger.connect(1000)).rejects.toThrow();
  });

  it('lets go without stopping anything, and a new Trace takes the terminal up again with its output', async () => {
    const { ptys, client } = await start(); const first = await client();
    await first.spawn(request('run-1')); first.close(); await new Promise((resolve) => setTimeout(resolve, 50));
    ptys[0].emit('kept while closed');
    const second = await client(); const [terminal] = await second.list();
    expect(terminal).toMatchObject({ id: 'run-1', pid: 777, meta: { sessionId: 's-run-1' } }); expect(ptys[0].calls).toEqual([]);
    const pty = second.adopt(terminal); expect((await second.tail(terminal.term)).toString()).toBe('kept while closed');
    const seen: string[] = []; pty.onData((text) => seen.push(text)); ptys[0].emit(' and after'); await until(() => seen.join('') === ' and after');
    pty.kill(); await until(() => ptys[0].calls.includes('kill'));
  });

  it('gives a kept terminal that ended after it was listed, before it was taken up, its exit', async () => {
    const { ptys, client } = await start(); const first = await client();
    await first.spawn(request('run-1')); first.close(); await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await client(); const [terminal] = await second.list();
    ptys[0].end(3); await new Promise((resolve) => setTimeout(resolve, 50));
    const pty = second.adopt(terminal); const exit = await new Promise((resolve) => pty.onExit(resolve));
    expect(exit).toEqual({ exitCode: 3 });
    // Dealt with: the runner forgets it.
    expect(await second.list()).toEqual([]);
  });

  it('gives a routine’s Discord address only to a runner that says it posts notices', async () => {
    const { client } = await start(); const trace = await client(); expect(trace.notices).toBe(true);
    const sent: RunnerRoutine[][] = []; Object.assign(trace, { send: (_kind: number, _term: number, value: { routines: RunnerRoutine[] }) => { sent.push(value.routines); } });
    const row = { id: 'r', botId: 'b', notice: { url: 'https://discord.test/hook', failed: 'x' } } as RunnerRoutine; trace.setRoutines([row]); expect(sent[0][0].notice).toEqual(row.notice);
    trace.notices = false; trace.setRoutines([row]); expect(sent[1]).toEqual([{ id: 'r', botId: 'b' }]);
  });

  it('lets go of a terminal taken up and not used, still running, to be taken up again', async () => {
    const { ptys, client } = await start(); const first = await client();
    await first.spawn(request('run-1')); first.close(); await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await client(); const [terminal] = await second.list();
    const unused = second.adopt(terminal); const seenUnused: string[] = []; unused.onData((text) => seenUnused.push(text));
    expect(second.release(terminal.term)).toBe(true); expect(second.has(terminal.term)).toBe(false);
    const pty = second.adopt(terminal); const seen: string[] = []; pty.onData((text) => seen.push(text));
    ptys[0].emit('later'); await until(() => seen.join('') === 'later'); expect(seenUnused).toEqual([]); expect(ptys[0].calls).toEqual([]);
  });

  it('joins a character split between two pieces of output', async () => {
    const { ptys, client } = await start(); const trace = await client(); const pty = await trace.spawn(request('run-1'));
    const seen: string[] = []; pty.onData((text) => seen.push(text));
    // ✓ is three bytes; two output frames split it (the runner's own frames always hold whole strings, so they are fed in).
    const receive = (bytes: number[]) => (trace as unknown as { receive(frame: { kind: number; term: number; payload: Buffer }): void }).receive({ kind: 10, term: pty.term, payload: Buffer.from(bytes) });
    receive([0xe2, 0x9c]); receive([0x93, 0x21]);
    expect(seen.join('')).toBe('✓!'); expect(ptys).toHaveLength(1);
  });

  it('draws the screen again from the kept output when the runner skipped output Trace fell behind on', async () => {
    const { ptys, client } = await start(); const trace = await client(); const pty = await trace.spawn(request('run-1'));
    const seen: string[] = []; pty.onData((text) => seen.push(text)); const redrawn: string[] = []; pty.onRedraw((kept) => redrawn.push(kept));
    ptys[0].emit('one '); ptys[0].emit('two'); await until(() => seen.join('') === 'one two');
    (trace as unknown as { receive(frame: { kind: number; term: number; payload: Buffer }): void }).receive({ kind: 14, term: pty.term, payload: Buffer.alloc(0) });
    await until(() => redrawn.length === 1); expect(redrawn).toEqual(['one two']);
  });
  it('draws output that comes after the kept output, in the same chunk too, after the redraw and not wiped by it', async () => {
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\trace-runner-client-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `trace-runner-client-${randomBytes(6).toString('hex')}.sock`);
    let socket!: net.Socket;
    // A runner that answers the tail request with output sent before it, the tail, and newer output, in one chunk.
    const server = net.createServer((connection) => { socket = connection; const reader = new FrameReader(); connection.on('error', () => {}); connection.on('data', (chunk) => { for (const frame of reader.push(chunk)) {
      if (frame.kind === Kind.hello) connection.write(encode(Kind.welcome, 0, { version: RUNNER_PROTOCOL, pid: 1, draining: false, pipes: true }));
      else if (frame.kind === Kind.spawn) connection.write(encode(Kind.spawned, 0, { id: 'run-1', term: 5, pid: 4321 }));
      else if (frame.kind === Kind.tail) connection.write(Buffer.concat([encode(Kind.output, 5, 'more '), encode(Kind.tail, 5, 'kept more '), encode(Kind.output, 5, 'newest')]));
    } }); });
    servers.push(server); await new Promise<void>((resolve) => server.listen(address, resolve));
    const trace = new RunnerClient(address, 's'); clients.push(trace); await trace.connect(); const pty = await trace.spawn(request('run-1'));
    const drawn: string[] = []; pty.onData((text) => drawn.push(`data ${text}`)); pty.onRedraw((kept) => drawn.push(`redraw ${kept}`));
    socket.write(encode(Kind.skipped, 5));
    await until(() => drawn.length >= 2); await new Promise((resolve) => setTimeout(resolve, 30));
    // "more " is in the kept output already; "newest" came after it.
    expect(drawn).toEqual(['redraw kept more ', 'data newest']);
  });
  it('answers a tail asked of a terminal the runner no longer has at once, empty', async () => {
    const { client } = await start(); const trace = await client();
    const started = Date.now(); expect((await trace.tail(42)).length).toBe(0); expect(Date.now() - started).toBeLessThan(2000);
  });
  it('reports its terminals ended when the runner goes away', async () => {
    const { client, dropAll } = await start(); const trace = await client(); const pty = await trace.spawn(request('run-1'));
    let exit: number | null = null; pty.onExit(({ exitCode }) => { exit = exitCode; }); let lost = false; trace.onLost = () => { lost = true; };
    dropAll(); await until(() => lost); expect(exit).toBe(1); expect(trace.connected).toBe(false);
  });
  it('runs a chat with pipes: its journal comes back in order, kept while Trace was away, and its stderr apart', async () => {
    const { ptys, client } = await start(); const trace = await client(); expect(trace.pipes).toBe(true);
    const chat = await trace.spawn({ ...request('chat-1'), pipe: true }); const errors: string[] = []; chat.onStderr((text) => errors.push(text));
    chat.write('{"type":"user"}\n'); await until(() => ptys[0].written.length === 1);
    ptys[0].emit('{"type":"assi'); ptys[0].emit('stant"}\n'); ptys[0].complain('a warning');
    await until(() => errors.length === 1); expect(errors).toEqual(['a warning']);
    trace.close();
    // While no Trace is connected the chat goes on; a Trace that comes back reads all of it from the journal.
    ptys[0].emit('{"type":"result"}\n');
    const back = await client(); const [listed] = await back.list(); expect(listed).toMatchObject({ id: 'chat-1', pipe: true });
    const journal = await back.journal(listed.term);
    expect(journal?.overflowed).toBe(false);
    expect(journal?.entries.map((entry) => [entry.dir, entry.data.toString()])).toEqual([['in', '{"type":"user"}\n'], ['out', '{"type":"assistant"}\n{"type":"result"}\n']]);
    // A terminal has no journal.
    await back.spawn(request('term-1')); const terminals = await back.list(); expect(await back.journal(terminals[1].term)).toBeNull();
  });

  it('keeps Trace\'s notes in a chat\'s journal, and takes a chat up with its journal, holding what came after it for the replayed chat', async () => {
    const { ptys, client } = await start(); const trace = await client(); expect(trace.notes).toBe(true);
    const chat = await trace.spawn({ ...request('chat-1'), pipe: true });
    chat.note(Buffer.from('noted')); chat.write('{"in":1}\n'); await until(() => ptys[0].written.length === 1);
    ptys[0].emit('{"out":1}\n'); await new Promise((resolve) => setTimeout(resolve, 30)); trace.close();
    ptys[0].emit('{"out":2}\n');
    const back = await client(); const [listed] = await back.list();
    // Written while the journal is asked for: it is in the journal, and is not given to the chat a second time.
    const taking = back.adoptChat(listed); ptys[0].emit('{"raced":1}\n');
    const { pty, journal } = await taking;
    expect(journal?.entries.map((entry) => [entry.dir, entry.data.toString()])).toEqual([['note', 'noted'], ['in', '{"in":1}\n'], ['out', '{"out":1}\n{"out":2}\n{"raced":1}\n']]);
    // Written after the journal: held until the replayed chat listens, then given to it once, before what comes later.
    ptys[0].emit('{"after":1}\n'); await new Promise((resolve) => setTimeout(resolve, 30));
    const seen: string[] = []; pty.onData((text) => seen.push(text)); expect(seen).toEqual(['{"after":1}\n']);
    ptys[0].emit('{"live":1}\n'); await until(() => seen.length === 2); expect(seen[1]).toBe('{"live":1}\n');
  });

  it('starts a chat\'s journal again from Trace\'s checkpoint, and says so when the runner is from an earlier Trace', async () => {
    const { ptys, client } = await start(); const trace = await client(); expect(trace.checkpoints).toBe(true);
    const chat = await trace.spawn({ ...request('chat-1'), pipe: true }); const at = Buffer.alloc(6); at.writeUIntBE(10, 0, 6);
    chat.write('{"in":1}\n'); await until(() => ptys[0].written.length === 1); ptys[0].emit('{"out":1}\n{"out":2}\n');
    expect(chat.checkpoint(Buffer.concat([at, Buffer.from('state')]))).toBe(true);
    const journal = await trace.journal(chat.term);
    expect(journal?.entries.map((entry) => [entry.dir, entry.data.toString()])).toEqual([['note', at.toString() + 'state'], ['out', '{"out":2}\n']]);
    trace.checkpoints = false; expect(chat.checkpoint(at)).toBe(false);
  });

  it('gives up on requests a runner that hangs does not answer, and stops a channel it starts too late', async () => {
    const address = process.platform === 'win32' ? `\\\\.\\pipe\\trace-runner-client-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `trace-runner-client-${randomBytes(6).toString('hex')}.sock`);
    const seen: Frame[] = []; let socket!: net.Socket;
    const server = net.createServer((connection) => { socket = connection; const reader = new FrameReader(); connection.on('error', () => {}); connection.on('data', (chunk) => { for (const frame of reader.push(chunk)) { seen.push(frame); if (frame.kind === Kind.hello) connection.write(encode(Kind.welcome, 0, { version: RUNNER_PROTOCOL, pid: 1, draining: false, pipes: true })); } }); });
    servers.push(server); await new Promise<void>((resolve) => server.listen(address, resolve));
    const trace = new RunnerClient(address, 's', 50); clients.push(trace); await trace.connect();
    await expect(trace.list()).rejects.toThrow('did not answer'); expect((await trace.tail(1)).length).toBe(0); expect(await trace.journal(1)).toBeNull();
    await expect(trace.spawn(request('run-late'))).rejects.toThrow('in time');
    // The runner starts it after all: it is stopped, not left running unseen beside the copy Trace started itself.
    socket.write(encode(Kind.spawned, 0, { id: 'run-late', term: 9, pid: 4321 }));
    await until(() => seen.some((frame) => frame.kind === Kind.signal && frame.term === 9));
  });
});
